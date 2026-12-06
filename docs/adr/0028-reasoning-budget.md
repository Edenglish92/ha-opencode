# ADR-0028 — The `reviewer` runs with a bounded reasoning budget

- Status: accepted
- Date: 2026-12-06
- Release: 0.11.6
- Supersedes: — · Superseded by: —

## Context

The agents ran on the `default` model variant, so no `reasoningEffort` was set:
nothing bounded the reasoning a review could spend before answering. Earlier
gate runs had shown the cost. The 0.11.3 gate took 753 s, spent 74 851
reasoning tokens and produced 680 output tokens; the 0.11.4 gate took 796 s,
spent 84 177 reasoning tokens and produced 1 509 output tokens.

A measurement was made on 2026-12-06, outside any session, on a frozen 0.11.4
diff (`070d0ed...bee4d8c`, 1345 lines), with an identical gate prompt and only
the model changing. Two pairs of runs were done, the second pair in inverted
order:

| Run | Model | Duration | Reasoning tokens | Findings |
| --- | --- | --- | --- | --- |
| A1 | default | 410 s | 55 153 | 4 |
| B1 | `#low` | 183 s | 17 151 | 6 |
| A2 | default | 760 s | 79 186 | 6 |
| B2 | `#low` | 280 s | 29 536 | 5 |

The gap is 2.2× then 2.7× on duration, and 3.2× then 2.7× on reasoning tokens.
Intra-arm variability is high (+85 % for A, +53 % for B): the order is robust,
not the absolute value.

Quality: the second pair shares four findings, and the extras are spread across
the arms rather than by model. No run produced a blocking finding, and the four
verdicts are conforming `PASS`es.

## Decision

`opencode_vscode/config/reviewer-agent.json` pins
`"model": "opencode-go/deepseek-v4.1-flash#low"`.

The root model does not keep the variant (step 0 of the 0.11.6 plan), so the
field belongs on the agent. `assist` is already pinned (0.9.3): that is the
precedent. No app option is added: no measurement covers `coder` or
`orchestrator`.

## Consequences

- On the measured corpus, reasoning cost drops 2.7× to 3.2× and duration 2.2×
  to 2.7×.
- The gate blocks a commit for less time.
- `scripts/check-writer-agents.sh` asserts the field and refuses a second model
  field (`variant`, `request`), so a silent change fails the local check and CI.
- The variant belongs to the model: changing the app's default model does not
  move the `reviewer`. Reverting it requires a new record.
- **Sensitivity to serious defects is not proved**: no run contained a blocking
  finding, so the next check must run on a diff that holds a known blocking
  defect. A faster `PASS` is not a better `PASS`.

## Rejected alternatives

- **An app option `agent_reasoning_effort`**: nothing measures the other agents,
  so it would change their cost with no evidence.
- **Putting the variant on the root model**: it is dropped silently, so the
  setting would look applied and change nothing.
- **`request.settings.reasoningEffort`**: it does not exist in V2, and
  `request.body` is not sent.

## Rollback

Remove the `model` line. The `reviewer` falls back to the app model without a
variant, which is the 0.11.5 behaviour; this record becomes `superseded` by the
one that states the withdrawal.
