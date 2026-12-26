# WebStorm workflow

WebStorm 2026.3.2 inspected src/engines using the Project Default profile. The offline CLI exited successfully. Its report contained 18 unresolved JS references, one unused global, one duplication finding, one CSS finding and nine writing checks. These are inspection findings, not a count of runtime failures.

The [report excerpt](tests/inspection.html) records HALF_LIFE_OPTIONS before the selector fix. To reproduce, inspect src/engines using Code → Inspect Code and review the JavaScript findings. The original local XML reports remain outside the distributable source. No license keys, IDE caches or private workspace state belong in the repository.
