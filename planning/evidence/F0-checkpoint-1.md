# F0 checkpoint 1 evidence

Recorded 2026-12-10T12:44:16.318388+00:00. WP-PLAN-R2, H1 macOS arm64, foundation/f0, scaffold base 17559462a85b7fcbdba5f9c8489b6e06626edd64.

- npm install --package-lock-only --ignore-scripts --no-audit --no-fund: exit 0.
- npm ci --no-audit --no-fund: exit 0.
- npm ls --all: exit 0.
- just build: exit 0, Aiken zero warnings/errors.
- CARDANO_INIT_REQUIRE_DEVNET=1 just test: exit 0. Aiken 7 checks pass; off-chain preliminary run 9 pass/1 intentionally gated skip; actual devnet run 10 pass/0 skip, 3 files pass. Real Settings/gift-card lifecycle 375290 ms.
- Smoke observation: slot 1826, height 34, block c52f41f9adb3ef6c4de1cbd1b7d7a885bdac5f01ed524b6c7e627d187a354285.
- Local strict log logs/f0-checkpoint-1-strict.log SHA-256 3de6fbdb4d67ea30cb3ed9080164fe5f290cf22d750ed02bbfc80bed7441f4de. Local generated logs remain ignored and are not public artifacts.
- Root JS lock SHA-256 b03eb7ba0aedaff0d00c425a81e171698498a799fcb63c02a6a1326e2492f654; Aiken lock SHA-256 8913d28251013ccbd2c62bfcfafd47ed53647135e23151b368971f72891ab05b.
- Independent reviewer reproduced/fixed prehook suppression failure and confirmed missing-blueprint build exit 0 using clean tracked sources. Original scaffold instructions byte-identical in planning/sources/AGENTS-scaffold.md.
- npm audit exit 1: 2 critical,7 high,9 moderate package findings. This is not an audit-clean claim. See dependency decision for bounded-path triage.

Fresh clean-checkout acceptance, V1 contracts and ownership controls remain pending. F0 is not PASSED and no consumers are released.
