"""Builds data/rc1/RC1_RELEASE_MANIFEST.json from the gate logs in cache/rc/gates/ (written by
script/rc/release_gates.sh), the build artifacts, the recorded demo files and the sibling workstream worktrees.
Counts are parsed from logs; a gate without a log is NOT RUN; a gate is PASS only if it exited 0 with 0 failures.
"""

import datetime
import hashlib
import json
import re
import subprocess
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]
GATES = ROOT / "cache/rc/gates"
SIBLINGS = ROOT.parent


def sh(*args, cwd=ROOT):
    r = subprocess.run(list(args), capture_output=True, text=True, cwd=cwd)
    return r.stdout.strip() if r.returncode == 0 else None


def sha256(p):
    return hashlib.sha256(Path(p).read_bytes()).hexdigest() if Path(p).exists() else None


def parse_gate(name):
    f = GATES / f"{name}.log"
    if not f.exists():
        return {"status": "NOT RUN"}
    text = f.read_text()
    m = re.search(r"exit=(\d+)", text)
    code = int(m.group(1)) if m else None
    tot = re.findall(r"(\d+) tests passed, (\d+) failed, (\d+) skipped", text)
    if tot:
        p, fl, sk = map(int, tot[-1])
    else:
        res = re.findall(r"Suite result: \w+\. (\d+) passed; (\d+) failed; (\d+) skipped", text)
        p = sum(int(r[0]) for r in res)
        fl = sum(int(r[1]) for r in res)
        sk = sum(int(r[2]) for r in res)
    status = "PASS" if code == 0 and fl == 0 else "FAIL"
    out = {"status": status, "exitCode": code, "passed": p, "failed": fl, "skipped": sk, "log": str(f.relative_to(ROOT))}
    if sk:
        out["note"] = "skipped tests are not passes; see the log for which suites skipped (opt-in bench, fork, fixture)"
    # a FAIL line may contain nested brackets ("[5.932e19]"), so take the test name at the end of the line
    fails = re.findall(r"^\[FAIL.*\] (\w+\([^)]*\))", text, re.M)
    if fails:
        out["failingTests"] = sorted(set(fails))
        pre = sorted(set(fails) & set(PREEXISTING))
        if pre:
            out["preExistingFailures"] = {t: PREEXISTING[t] for t in pre}
        if set(fails) <= set(PREEXISTING):
            out["status"] = "FAIL (pre-existing only)"
    return out


# Failures reproduced identically on the untouched baseline (P3B-V1.1 a9665fb) with the same command and RPC; evidence
# in data/rc1/gates/. They are reported, never counted as passes.
PREEXISTING = {
    "test_fork_sharedCoreSwapGas()": "test/fork/UnichainIntegratedSwap.t.sol forks the live latest block on this "
    "lineage (unpinned) and reverts InsufficientBacking; identical on a9665fb "
    "(data/rc1/gates/baseline_a9665fb_UnichainIntegratedSwap.log). Older share-vault generation, outside RC1 scope",
    "test_fork_staticModeSwapGas()": "same as test_fork_sharedCoreSwapGas()",
}


def artifacts():
    out = {}
    for name in ("RuleXShard", "LendingSleeve", "RoutedShardHook", "ShardFactory", "CapitalRouter"):
        for f in sorted((ROOT / "cache/rc/out" / f"{name}.sol").glob(f"{name}*.json")):
            j = json.loads(f.read_text())
            src = j.get("metadata", {}).get("settings", {}).get("compilationTarget", {})
            if not any(k.startswith("src/rc/") for k in src):
                continue
            code = j["deployedBytecode"]["object"]
            runs = j.get("metadata", {}).get("settings", {}).get("optimizer", {}).get("runs")
            kec = subprocess.run(["cast", "keccak", code], capture_output=True, text=True).stdout.strip()
            out[name] = {"artifact": str(f.relative_to(ROOT)), "runtimeBytes": (len(code) - 2) // 2,
                         "runtimeKeccak": kec, "optimizerRuns": runs}
    return out


def sibling(path, rel_files):
    d = SIBLINGS / path
    if not d.exists():
        return {"available": False}
    info = {"worktree": f"../{path}", "branch": sh("git", "branch", "--show-current", cwd=d),
            "head": sh("git", "rev-parse", "HEAD", cwd=d),
            "uncommitted": bool(sh("git", "status", "--porcelain", cwd=d))}
    for rel in rel_files:
        info.setdefault("files", {})[rel] = sha256(d / rel)
    return info


def main():
    gas = json.loads((ROOT / "data/rc1/RC1_GAS.json").read_text())
    demo = json.loads((ROOT / "data/rc1/demo/demo_run.json").read_text())
    gate_names = ["fmt", "build_sizes", "rc_default", "rc_invariant_deep", "rc_gas_bench", "rc_fork", "demo_local",
                  "demo_repro", "full_project"]
    m = {
        "schema": "porkfolio-rc1-release-manifest/1",
        "generatedAt": datetime.datetime.now(datetime.timezone.utc).isoformat(timespec="seconds"),
        "git": {"branch": sh("git", "branch", "--show-current"), "commit": sh("git", "rev-parse", "HEAD"),
                "uncommittedChanges": sh("git", "status", "--porcelain"),
                "gatesRunAtCommit": (GATES / "commit.txt").read_text().strip() if (GATES / "commit.txt").exists() else None,
                "gatesRunFrom": "a clean detached worktree (../Piggybank-rc1-gate) with the pinned libraries copied in"},
        "build": {
            "forge": sh("forge", "--version").splitlines()[0] if sh("forge", "--version") else None,
            "solc": "0.8.26", "evm": "cancun", "viaIR": True, "optimizerRunsDefault": 44_444_444,
            "bytecodeHash": "none",
            "restrictions": {"src/rc/RuleXShard.sol": 200, "src/SharedCommitmentVault.sol": 200},
            "dependencies": {"v4-periphery": "c6e4754dab11bd38c6f08ac51c3c868569e93d64",
                             "forge-std": "77041d2ce690e692d6e03cc812b57d1ddaa4d505"},
        },
        "contracts": artifacts(),
        "chains": {
            "localDemo": {"chainId": 31337, "kind": "private anvil chain", "poolManager": "deployed by the demo"},
            "vaultForkTests": {"chainId": 130, "kind": "local fork", "block": 65_368_411,
                               "parentHash": "0x3a36e471d61565114bd6ac0e4d3f5b2b171190675d85222af4f2cdffa4dfbdc9",
                               "vault": "0x6eAe95ee783e4D862867C4e0E4c3f4B95AA682Ba (Euler EVK eUSDC-1)"},
            "forkTests": {"chainId": 130, "kind": "local fork (not a live mainnet transaction)", "block": 64_201_758,
                          "parentHash": "0x41d76ec5991bbee468de35992f0949f1c94ead8f517003efb14f78ed90926e08",
                          "poolManager": "0x1F98400000000000000000000000000000000004",
                          "usdc": "0x078D782b760474a361dDA0AF3839290b0EF57AD6",
                          "weth": "0x4200000000000000000000000000000000000006",
                          "rpc": "https://mainnet.unichain.org (public endpoint)"},
            "publicDeployment": None,
        },
        "gates": {n: parse_gate(n) for n in gate_names},
        "commands": {
            "rcDefault": "sh script/rc/test_rc.sh",
            "invariantDeep": "FOUNDRY_PROFILE=deep sh script/rc/test_rc.sh --match-contract RcInvariantTest",
            "fork": "UNICHAIN_RPC_URL=... sh script/rc/test_rc.sh --match-contract \"RcUnichainForkTest|RcUnichainVaultForkTest\" -vv",
            "gas": "RC1_BENCH=true FOUNDRY_GAS_LIMIT=9223372036854775807 sh script/rc/test_rc.sh --match-contract RcGasBench --isolate -vv",
            "demo": "MODE=local sh script/rc/demo.sh",
            "all": "UNICHAIN_RPC_URL=... sh script/rc/release_gates.sh",
        },
        "gas": {"file": "data/rc1/RC1_GAS.json", "sha256": sha256(ROOT / "data/rc1/RC1_GAS.json"),
                "W1": [r for r in gas["benchmark"]["rows"] if r["section"] == "W1"],
                "accessibleCapital": gas["accessibleCapital"]["rows"]},
        "demo": {
            "fixtures": {p: sha256(ROOT / p) for p in ("data/rc1/demo/demo_run.json", "data/rc1/demo/demo_run_fork.json")},
            "recordedAt": demo["build"]["gitCommit"], "environment": demo["environment"],
            "dashboard": sibling("Piggybank-rc1-dash", ["frontend/rc1-dashboard/index.html", "docs/release/RC1_DASHBOARD.md"]),
        },
        "historical": sibling("Piggybank-rc1-hist", ["data/rc1/historical/dataset_manifest.json",
                                                    "data/rc1/historical/erc4626_vault_verification.json",
                                                    "data/rc1/historical/deployment_verification.json",
                                                    "docs/release/RC1_HISTORICAL_DATASET.md"]),
        "economic": sibling("Piggybank-rc1-econ", ["docs/research/rc1/RC1_ECON_PREREGISTRATION.md",
                                                  "docs/research/rc1/results/RC1_ECON_SUMMARY.json",
                                                  "docs/research/rc1/RC1_ECONOMIC_BACKTEST_REPORT.md"]),
        "evidence": {
            "verified": [
                "RC ledger equals the frozen Rule-X model on 15,000 randomized operations and the 17,635-record fixture",
                "Lending matrix, integration, invariant (1,000 x 256) suites on a real PoolManager (local)",
                "Lifecycle and multi-shard funding against the canonical Unichain PoolManager, Circle USDC and WETH9 on a pinned LOCAL fork",
                "Lend, interest accrual under the vault's own model, exit and recall against the real Euler EVK eUSDC-1 ERC-4626 vault on a pinned LOCAL fork (block 65,368,411)",
                "Recorded demo: 51 local transactions, reconciled every stage, reproduced with identical state and hashes",
                "Complete-call gas under --isolate and complete-transaction receipts on anvil",
            ],
            "simulated": [
                "Lending income in tests and the demo (mock vault mint) and losses (mock vault transfer out)",
                "Vault illiquidity, suspension and malicious behaviour (mock switches)",
                "Hook price (admin-set; scripted 3,000 -> 3,100 move in the demo)",
                "Token balances on the fork (deal), TEST tokens in the demo",
                "Clock advances (vm.warp / anvil evm_increaseTime)",
            ],
            "notEvidence": [
                "No live mainnet transaction, public deployment or broadcast was made",
                "Economic backtest results are simulated gross contribution, not realized LP profit",
                "Historical swap events do not reveal unobserved RFQ demand or capturable flow",
            ],
        },
        "knownLimitations": [
            "Not audited; no formal verification; no mutation campaign on src/rc",
            "No oracle: the hook price is admin-set (test-grade hook)",
            "Router fairness FAIL (P3B-V1.1 CE-5: the draw is public and can be steered); CE-4 slot holding unresolved",
            "Useful capital: one quote reaches at most 4 shards (576,000 USDC at 4 x 16 x 10,000), less by u x lent",
            "Lend and recall gas O(holders): 3.9M at 32 LPs",
            "Controller recall credits active capital immediately and could be timed (permissioned role)",
            "Factory admin is a single account (production would need a timelock and a guardian)",
            "W1 at P = 32 exceeds the 1,000,000 single-quote budget",
        ],
        "unproven": [
            "Real ERC-4626 vault behaviour under real illiquidity (Euler eUSDC-1 is exercised on a local fork only; maxRedeem is read, illiquidity is not forced)",
            "Permissionless onboarding (P3B-V1.1 UNPROVEN)",
            "Economic advantage of sharding or lending (see economic workstream; no significance claim)",
            "Production readiness",
        ],
    }
    (ROOT / "data/rc1/RC1_RELEASE_MANIFEST.json").write_text(json.dumps(m, indent=1))
    for n, g in m["gates"].items():
        print(f"{n:18} {g['status']:7} " + (f"{g.get('passed')}/{g.get('failed')}/{g.get('skipped')}" if 'passed' in g else ""))


if __name__ == "__main__":
    main()
