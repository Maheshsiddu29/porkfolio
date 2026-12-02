"""Unit tests of `ledger.py guard`, the check that stops a completed or half-finished LP exit or trade from being sent
twice. No RPC is needed: the guard reads only the ledger file.

Why it matters: `RuleXShard.redeem(frac)` exits `frac` of what is left on every call, and a swap stage opens a new
quote on every run. After an interrupted forge run, the recovery procedure is "sync, then re-run the same stage";
without the guard, an exit whose claims were already converted (or a completed swap) would be sent again.

Run: python3 -I test/live02/ledger_guard_test.py
"""

import json
import os
import subprocess
import sys
import tempfile

ROOT = os.path.dirname(os.path.dirname(os.path.dirname(os.path.abspath(__file__))))
LEDGER_PY = os.path.join(ROOT, "script", "live02", "ledger.py")
SHARD = "0x00000000000000000000000000000000000000aa"
OTHER = "0x00000000000000000000000000000000000000bb"


def tx(stage, selector, to, status=1):
    return {"stage": stage, "selector": selector, "to": to, "status": status, "hash": "0x" + os.urandom(32).hex()}


def ledger(stages, txs):
    return {"contracts": {"shard": {"address": SHARD}}, "stages": stages, "transactions": txs}


def guard(led, stage, sig, rerun=None):
    with tempfile.NamedTemporaryFile("w", suffix=".json", delete=False) as f:
        json.dump(led, f)
    env = {k: v for k, v in os.environ.items() if k != "LIVE02_RERUN_COMPLETE"}
    if rerun is not None:
        env["LIVE02_RERUN_COMPLETE"] = rerun
    r = subprocess.run(
        [sys.executable, "-I", LEDGER_PY, "guard", "--ledger", f.name, "--stage", stage, "--sig", sig],
        capture_output=True, text=True, env=env,
    )
    os.unlink(f.name)
    return r.returncode, r.stdout.strip(), r.stderr.strip()


def main():
    failures = []

    def expect(name, got, want):
        ok = got[0] == want[0] and (want[1] is None or got[1] == want[1])
        print(("PASS " if ok else "FAIL ") + name, got[:2])
        if not ok:
            failures.append(name)

    redeem = "0xdb006a75"
    approve = "0x426a8493"
    complete_exit = ledger({"lp2_exit": {"status": "complete"}}, [tx("lp2_exit", redeem, SHARD), tx("lp2_exit", approve, OTHER)])
    # A completed exit is refused outright: a re-run would redeem a further fraction.
    expect("complete exit refused", guard(complete_exit, "lp2_exit", "lpRedeemR(uint256)"), (1, None))
    # The explicit override still reports the recorded redeem, so lpRedeemR refuses a second redeem anyway.
    expect("override still flags the redeem", guard(complete_exit, "lp2_exit", "lpRedeemR(uint256)", "true"), (0, "true"))
    # Partial exit with the redeem recorded (claims conversion interrupted): allowed to resume, redeem flagged so only
    # the conversion can be sent.
    partial = ledger({"lp2_exit": {"status": "partial"}}, [tx("lp2_exit", redeem, SHARD)])
    expect("partial exit after redeem: resume, flagged", guard(partial, "lp2_exit", "lpRedeemR(uint256)"), (0, "true"))
    # Partial exit whose redeem reverted on chain: a fresh redeem is legitimate.
    reverted = ledger({"lp2_exit": {"status": "partial"}}, [tx("lp2_exit", redeem, SHARD, status=0)])
    expect("reverted redeem not counted", guard(reverted, "lp2_exit", "lpRedeemR(uint256)"), (0, "false"))
    # A redeem selector sent to some other contract is not a shard exit.
    elsewhere = ledger({"x": {"status": "partial"}}, [tx("x", redeem, OTHER)])
    expect("redeem to another target not counted", guard(elsewhere, "x", "lpRedeemR(uint256)"), (0, "false"))
    # A redeem recorded under another stage label does not block this label (a planned later exit).
    expect("other label independent", guard(complete_exit, "lp2_exit_2", "lpRedeemR(uint256)"), (0, "false"))
    # Fresh stage: nothing recorded.
    expect("fresh stage", guard(ledger({}, []), "lp1_exit", "lpRedeemR(uint256)"), (0, "false"))
    # Completed trades are refused (a re-run opens another quote).
    done_swap = ledger({"swap_hookA": {"status": "complete"}}, [])
    expect("complete swapA refused", guard(done_swap, "swap_hookA", "swapA(uint256,uint256,uint256)"), (1, None))
    done_swapb = ledger({"swap_hookB": {"status": "complete"}}, [])
    expect("complete swapB refused", guard(done_swapb, "swap_hookB", "swapB(uint256,uint256,uint256)"), (1, None))
    # A completed funding is refused: `fund` tops up to a target, so after the LP deposited it would send again.
    done_fund = ledger({"fund_lp1": {"status": "complete"}}, [])
    expect("complete fund refused", guard(done_fund, "fund_lp1", "fund(address,uint256,uint256)"), (1, None))
    # A partial funding (pUSD sent, pETH not) may resume.
    part_fund = ledger({"fund_trader": {"status": "partial"}}, [])
    expect("partial fund resumes", guard(part_fund, "fund_trader", "fund(address,uint256,uint256)"), (0, "false"))
    # Idempotent signatures may be re-run after completion (they send nothing that changes the outcome).
    for label, sig in (
        ("tokens", "stageTokens()"),
        ("join_router", "joinIfNeeded()"),
        ("recover_hookB_2", "recoverDue(uint256,uint256)"),
        ("trader_approve", "traderApprove(uint160,uint160,uint48)"),
        ("lp1_deposit", "lpDepositR(uint256)"),
    ):
        expect(f"idempotent {sig} allowed", guard(ledger({label: {"status": "complete"}}, []), label, sig), (0, "false"))
    print(f"{len(failures)} failed")
    sys.exit(1 if failures else 0)


if __name__ == "__main__":
    main()
