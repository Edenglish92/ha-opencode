#!/usr/bin/env python3
"""Test hermetique des en-tetes OpenCode 2.6.x dans opencode_assist.

Stdlib seulement : les dependances tierces (aiohttp, voluptuous, homeassistant)
sont remplacees par des stubs dans sys.modules avant l'import des modules du
composant. Verifie que :
  - OpenCodeClient._async_request (GET et POST) envoie
    Accept: application/json et le Basic auth opencode:<mot de passe> ;
  - config_flow._async_validate envoie les memes en-tetes sur son GET ;
code 0 si tout est conforme, code 1 avec message clair sinon.
"""

from __future__ import annotations

import asyncio
import importlib
import pathlib
import sys
import types

ROOT = pathlib.Path(__file__).resolve().parent.parent
COMPONENT = ROOT / "integrations" / "opencode_assist"
PASSWORD = "test-opencode-password"


def fail(message: str) -> None:
    print(f"erreur: {message}", file=sys.stderr)
    raise SystemExit(1)


# --- Stubs des dependances tierces ---------------------------------------

class BasicAuth:
    def __init__(self, login: str, password: str) -> None:
        self.login = login
        self.password = password


class ClientTimeout:
    def __init__(self, total: float | None = None, **kwargs: object) -> None:
        self.total = total


class ClientError(Exception):
    pass


aiohttp = types.ModuleType("aiohttp")
aiohttp.BasicAuth = BasicAuth
aiohttp.ClientTimeout = ClientTimeout
aiohttp.ClientError = ClientError
sys.modules["aiohttp"] = aiohttp


def _unsupported(name: str):
    def call(*_args: object, **_kwargs: object) -> None:
        raise RuntimeError(f"stub voluptuous.{name} appele")

    return call


vol = types.ModuleType("voluptuous")
for _name in ("Schema", "Required", "Optional", "All", "Coerce", "Range"):
    setattr(vol, _name, _unsupported(_name))
sys.modules["voluptuous"] = vol


class ConfigFlow:
    def __init_subclass__(cls, **kwargs: object) -> None:
        super().__init_subclass__()


class OptionsFlow:
    pass


class ConfigEntry:
    pass


class HomeAssistant:
    pass


class _Selector:
    def __init__(self, *args: object, **kwargs: object) -> None:
        self.args = args
        self.kwargs = kwargs


class TextSelector(_Selector):
    pass


class TextSelectorConfig:
    def __init__(self, *args: object, **kwargs: object) -> None:
        self.args = args
        self.kwargs = kwargs


class TextSelectorType:
    PASSWORD = "password"


_ACTIVE_SESSION: dict[str, object] = {"session": None}


def async_get_clientsession(_hass: object) -> object:
    session = _ACTIVE_SESSION["session"]
    if session is None:
        raise RuntimeError("stub async_get_clientsession sans session active")
    return session


hass_pkg = types.ModuleType("homeassistant")
hass_pkg.__path__ = []
helpers_pkg = types.ModuleType("homeassistant.helpers")
helpers_pkg.__path__ = []
config_entries = types.ModuleType("homeassistant.config_entries")
config_entries.ConfigEntry = ConfigEntry
config_entries.ConfigFlow = ConfigFlow
config_entries.ConfigFlowResult = dict
config_entries.OptionsFlow = OptionsFlow
core = types.ModuleType("homeassistant.core")
core.HomeAssistant = HomeAssistant
aiohttp_client = types.ModuleType("homeassistant.helpers.aiohttp_client")
aiohttp_client.async_get_clientsession = async_get_clientsession
selector = types.ModuleType("homeassistant.helpers.selector")
selector.TextSelector = TextSelector
selector.TextSelectorConfig = TextSelectorConfig
selector.TextSelectorType = TextSelectorType
sys.modules["homeassistant"] = hass_pkg
sys.modules["homeassistant.helpers"] = helpers_pkg
sys.modules["homeassistant.config_entries"] = config_entries
sys.modules["homeassistant.core"] = core
sys.modules["homeassistant.helpers.aiohttp_client"] = aiohttp_client
sys.modules["homeassistant.helpers.selector"] = selector

# Package opencode_assist sans executer son __init__.py (qui importe Home
# Assistant au chargement) ; seuls api.py et config_flow.py sont importes.
pkg = types.ModuleType("opencode_assist")
pkg.__path__ = [str(COMPONENT)]
sys.modules["opencode_assist"] = pkg


# --- Fausse session aiohttp ----------------------------------------------

class FakeResponse:
    def __init__(self, status: int = 200, data: object = None) -> None:
        self.status = status
        self._data = data if data is not None else {}

    async def __aenter__(self) -> "FakeResponse":
        return self

    async def __aexit__(self, exc_type: object, exc: object, tb: object) -> bool:
        return False

    async def json(self, content_type: object = None) -> object:
        return self._data


class FakeSession:
    def __init__(self) -> None:
        self.calls: list[dict[str, object]] = []

    def _record(self, method: str, url: str, kwargs: dict[str, object]) -> FakeResponse:
        self.calls.append({"method": method, "url": url, "kwargs": kwargs})
        return FakeResponse(200, {"data": {"id": "ses_test"}})

    def request(self, method: str, url: str, **kwargs: object) -> FakeResponse:
        return self._record(method, url, kwargs)

    def get(self, url: str, **kwargs: object) -> FakeResponse:
        return self._record("GET", url, kwargs)


def check_call(label: str, call: dict[str, object]) -> None:
    kwargs = call["kwargs"]
    assert isinstance(kwargs, dict)
    headers = kwargs.get("headers")
    if not isinstance(headers, dict) or headers.get("Accept") != "application/json":
        fail(
            f"{label}: en-tete Accept: application/json absent "
            f"(headers={headers!r})"
        )
    auth = kwargs.get("auth")
    if not isinstance(auth, BasicAuth):
        fail(f"{label}: auth BasicAuth absente (auth={auth!r})")
    if auth.login != "opencode" or auth.password != PASSWORD:
        fail(
            f"{label}: Basic auth attendu opencode:<mot de passe>, "
            f"recu login={auth.login!r}"
        )


async def run_checks() -> None:
    api = importlib.import_module("opencode_assist.api")
    config_flow = importlib.import_module("opencode_assist.config_flow")

    # 1. OpenCodeClient._async_request : GET et POST.
    session = FakeSession()
    client = api.OpenCodeClient(session, "127.0.0.1", 4096, PASSWORD)
    await client._async_request("GET", "/api/info")
    await client._async_request("POST", "/api/session", json={"agent": "assist"})
    if len(session.calls) != 2:
        fail(f"client: 2 appels attendus, {len(session.calls)} observes")
    methods = [call["method"] for call in session.calls]
    if methods != ["GET", "POST"]:
        fail(f"client: methodes inattendues {methods!r}")
    for call in session.calls:
        check_call(f"client {call['method']} {call['url']}", call)
    print("OK OpenCodeClient._async_request (GET + POST) : Accept JSON + Basic opencode")

    # 2. config_flow._async_validate : GET /api/info.
    validate_session = FakeSession()
    _ACTIVE_SESSION["session"] = validate_session
    await config_flow._async_validate(object(), "127.0.0.1", 4096, PASSWORD)
    if len(validate_session.calls) != 1:
        fail(
            f"config_flow: 1 appel attendu, {len(validate_session.calls)} observes"
        )
    call = validate_session.calls[0]
    if call["url"] != "http://127.0.0.1:4096/api/info":
        fail(f"config_flow: URL inattendue {call['url']!r}")
    check_call("config_flow GET /api/info", call)
    print("OK config_flow._async_validate : Accept JSON + Basic opencode")


def main() -> None:
    try:
        asyncio.run(run_checks())
    except SystemExit:
        raise
    except Exception as err:  # noqa: BLE001 - test : toute erreur est un echec
        fail(f"exception inattendue: {type(err).__name__}: {err}")


if __name__ == "__main__":
    main()
