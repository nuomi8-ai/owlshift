You are fixing exactly one SonarQube issue in this repository checkout (branch for AaKIwI7l9O4JGqD7X0lw).

## The issue
- Key: AaKIwI7l9O4JGqD7X0lw
- Project: nuomi8-ai_owlshift
- Rule: typescript:S1534
- Type / severity: BUG / MAJOR
- Location: nuomi8-ai_owlshift:src/state.ts, line 196
- Message: Duplicate name 'issueKey'.
- SonarQube: https://sonarcloud.io/project/issues?id=nuomi8-ai_owlshift&issues=AaKIwI7l9O4JGqD7X0lw&open=AaKIwI7l9O4JGqD7X0lw

## The crew's brief (from Scout)
[
  {
    "issueKey": "AaKIwI7l9O4JGqD7X0lw",
    "risk": "low",
    "score": 95,
    "reason": "Fixing a duplicate property name in an object literal or interface is safe and self-contained.",
    "brief": "In src/state.ts around line 196, remove or rename the duplicate 'issueKey' property to resolve the collision. Do not modify surrounding logic or state structures unless required for compilation. Run existing test suites (e.g., npm test) to verify that state handling and type definitions remain valid."
  }
]

## Rules of the night shift
1. Fix this issue and nothing else. Keep the change minimal and behaviour-preserving.
2. Do not touch unrelated code, formatting, or files outside the fix.
3. Add or adjust a test when the fix changes behaviour.
4. Run `npm test --silent` and make sure it passes before you finish.
5. Do NOT run git commit, git push, or open pull requests — the Night crew commits your work after tests pass.
6. When finished, reply with a short summary: what you changed and why.
