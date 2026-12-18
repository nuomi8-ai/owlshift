# legacy-ledger (Owlshift demo target)

A ~40-line sample invoice ledger with deliberate, SonarQube-detectable smells
(loose equality, an unused variable, `var` in a loop, string concatenation, a
nested ternary). `npm test` runs the real tests with `node --test`.

Owlshift's tests and the `plug-pull` demo copy this folder into a temporary git
repository and point a fake SonarQube Cloud endpoint + a fake `tirion` CLI at it,
so the whole crew (triage → Tirion fix → tests → pull request → quality gate →
morning report) can be demonstrated with no API keys and no network.
