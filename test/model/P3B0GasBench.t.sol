// SPDX-License-Identifier: MIT
pragma solidity 0.8.26;

import {Test, console2} from "forge-std/Test.sol";
import {ClaimsBookModel} from "./ClaimsBookModel.sol";

/// @notice Minimum storage work of any exact per-LP materialization of one funding and one settlement: one packed
///         capacity/exposure word per LP (read and rewritten) and one stake word per LP and quote (written at funding,
///         read and cleared at settlement), with floor division only. It omits everything else rule X needs
///         (largest remainder, the 90% check, pending capacity, lots), so it is a lower bound, not an implementation.
contract ExactTouchFloor {
    /// @dev LP i -> capacity (high 128 bits) | committed USDC (low 128 bits), raw units.
    mapping(uint256 => uint256) internal acct;
    /// @dev quote -> LP -> stake (raw USDC).
    mapping(uint256 => mapping(uint256 => uint256)) internal stake;
    /// @dev LP -> free USDC returned by settlements (raw).
    mapping(uint256 => uint256) internal credit;
    uint256 internal total;

    function seed(uint256 n, uint256 cap) external {
        for (uint256 i; i < n; ++i) {
            acct[i] = cap << 128;
        }
        total = n * cap;
    }

    function fund(uint256 k, uint256 q, uint256 n) external {
        uint256 A = total;
        for (uint256 i; i < n; ++i) {
            uint256 w = acct[i];
            uint256 f = q * (w >> 128) / A;
            acct[i] = (((w >> 128) - f) << 128) | ((w & type(uint128).max) + f);
            stake[k][i] = f;
        }
        total = A - q;
    }

    function settle(uint256 k, uint256 q, uint256 back, uint256 n) external {
        for (uint256 i; i < n; ++i) {
            uint256 f = stake[k][i];
            delete stake[k][i];
            credit[i] += back * f / q;
            acct[i] -= f;
        }
    }
}

/// @notice Cost of realizing one LP in the exact rational construction (P3B0 proof section 5) by replaying the global
///         log of linear maps since the LP's checkpoint. Each map is one storage word: a funding (alpha, 1e18 fixed
///         point, and the slot it opens) or a settlement (the slot it closes and the USDC and counter-asset results per
///         unit of stake, 1e18 fixed point). The LP's state (free USDC, free counter asset, stakes in up to 64 slots)
///         lives in memory during the replay. Fixed point here is for gas measurement only; it is not rule X's rounding.
contract MapReplay {
    uint256 internal constant ONE = 1e18;
    uint256 internal constant U = 900_000;
    uint256 internal constant PPM = 1_000_000;
    /// @dev map n: kind (bit 255: 1 = settlement) | slot (bits 240..247) | a (bits 120..239) | b (bits 0..119)
    mapping(uint256 => uint256) internal maps;
    uint256 public count;

    function append(uint256 n, uint256 slots) external {
        uint256 c = count;
        for (uint256 i; i < n; ++i) {
            uint256 slot = (c + i) % slots;
            // alternate: fund the slot, later settle it (open quotes cycle through `slots`)
            if (((c + i) / slots) % 2 == 0) {
                maps[c + i] = (slot << 240) | (uint256(2e16) << 120); // alpha = 2%
            } else {
                maps[c + i] = (uint256(1) << 255) | (slot << 240) | (uint256(101e16) << 120) | 0; // +1% in USDC
            }
        }
        count = c + n;
    }

    function realize(uint256 from, uint256 un) external view returns (uint256, uint256) {
        uint256[64] memory s;
        uint256 E;
        uint256 w;
        uint256 to = count;
        for (uint256 n = from; n < to; ++n) {
            uint256 m = maps[n];
            uint256 slot = (m >> 240) & 0xff;
            uint256 a = (m >> 120) & ((1 << 120) - 1);
            if (m >> 255 == 0) {
                uint256 cap = (U * un - (PPM - U) * E) / PPM;
                uint256 f = cap * a / ONE;
                un -= f;
                E += f;
                s[slot] = f;
            } else {
                uint256 f = s[slot];
                s[slot] = 0;
                E -= f;
                un += f * a / ONE;
                w += f * (m & ((1 << 120) - 1)) / ONE;
            }
        }
        return (un, w);
    }
}

/// @notice One dense node of a segment tree over the map log: the composition of a range of maps as a (2 + m) x (2 + m)
///         matrix (1e18 fixed point). Measures writing a node and applying a stored node to an LP's state vector.
contract DenseNode {
    mapping(uint256 => uint256) internal cell;

    function write(uint256 d) external {
        for (uint256 i; i < d * d; ++i) {
            cell[i] = 1e18 + i;
        }
    }

    function apply_(uint256 d, uint256[] calldata x) external view returns (uint256[] memory y) {
        y = new uint256[](d);
        for (uint256 i; i < d; ++i) {
            uint256 acc;
            for (uint256 j; j < d; ++j) {
                acc += cell[i * d + j] * x[j] / 1e18;
            }
            y[i] = acc;
        }
    }
}

/// @notice P3B-0 scalability benchmark (docs/engineering/P3B0_GAS_BENCHMARK.md). Measured with gasleft() around one
///         external call, storage accesses with vm.record / vm.accesses (counts include repeated accesses to the same
///         slot). Nothing here is a production design: ClaimsBookModel is the executable specification (O(LPs) and
///         O(lots) by construction); the helper contracts above measure the cost floors of the designs discussed.
contract P3B0GasBenchTest is Test {
    uint256 internal constant M = 1e6;
    uint256 internal constant ETH = 1e18;
    uint256 internal constant T0 = 100_000;

    struct G {
        uint256 gas;
        uint256 reads;
        uint256 writes;
    }

    function _measure(address target, bytes memory call) internal returns (G memory g) {
        vm.record();
        uint256 before = gasleft();
        (bool ok,) = target.call(call);
        g.gas = before - gasleft();
        require(ok, "call failed");
        (bytes32[] memory r, bytes32[] memory w) = vm.accesses(target);
        g.reads = r.length;
        g.writes = w.length;
    }

    function _row(string memory what, uint256 n, G memory g) internal pure {
        console2.log(string.concat(what, " n=", vm.toString(n)), g.gas, g.reads, g.writes);
    }

    /// Reference model: every operation that touches LPs, at 1 .. 1,000 equal LPs (1,000 USDC each, so the split has
    /// no remainder and the model's quadratic remainder loop does not run; see the sybil test for remainders).
    function test_modelScaling() public {
        uint256[5] memory sizes = [uint256(1), 10, 100, 400, 1000];
        console2.log("operation, gas, storage reads, storage writes");
        for (uint256 z; z < sizes.length; ++z) {
            uint256 n = sizes[z];
            vm.pauseGasMetering();
            ClaimsBookModel m = new ClaimsBookModel(900_000, 12, 86_400);
            for (uint256 i = 1; i <= n; ++i) {
                m.deposit(uint32(i), [1000 * M, 0], 0, 0);
            }
            vm.resumeGasMetering();
            uint256 q = n * 100 * M;
            _row("fund", n, _measure(address(m), abi.encodeCall(m.fund, (1, q, T0))));
            _row("fill", n, _measure(address(m), abi.encodeCall(m.fill, (1, n * ETH / 30))));
            _row("recycle+settle", n, _measure(address(m), abi.encodeCall(m.recycle, (1, q + q / 10))));
            _row("fund", n, _measure(address(m), abi.encodeCall(m.fund, (2, q, T0 + 1))));
            _row("lapse+settle", n, _measure(address(m), abi.encodeCall(m.lapse, (2))));
            _row("exit 50% (1 lot)", n, _measure(address(m), abi.encodeCall(m.redeem, (1, 500_000, T0 + 2))));
            if (n > 1) {
                _row("lock (queued exit)", n, _measure(address(m), abi.encodeCall(m.request, (2, 500_000, T0 + 3))));
                _row("complete (claim)", n, _measure(address(m), abi.encodeCall(m.complete, (1, T0 + 3 + 3600))));
            }
            vm.pauseGasMetering();
            m.fund(3, q / 2, T0 + 4000);
            m.fill(3, n * ETH / 60);
            m.redeem(uint32(n), 1_000_000, T0 + 4001);
            vm.resumeGasMetering();
            _row("leaver release", n, _measure(address(m), abi.encodeCall(m.release, (3, uint32(n)))));
            if (n == 1) console2.log("model runtime bytes", address(m).code.length);
        }
    }

    /// Inactive LPs (counter asset only: zero funding capacity) still cost every funding in the model, which scans all
    /// known LPs. An optimized exact ledger could skip them; it cannot skip an LP with one raw unit of capacity.
    function test_inactiveLpsAddCost() public {
        uint256[3] memory ks = [uint256(0), 100, 1000];
        for (uint256 z; z < ks.length; ++z) {
            vm.pauseGasMetering();
            ClaimsBookModel m = new ClaimsBookModel(900_000, 12, 86_400);
            for (uint256 i = 1; i <= 10; ++i) {
                m.deposit(uint32(i), [1000 * M, 0], 0, 0);
            }
            for (uint256 i; i < ks[z]; ++i) {
                m.deposit(uint32(1000 + i), [uint256(0), ETH / 1000], 0, 0);
            }
            vm.resumeGasMetering();
            _row("fund 10 active + inactive", ks[z], _measure(address(m), abi.encodeCall(m.fund, (1, 1000 * M, T0))));
            _row("lapse 10 funders", ks[z], _measure(address(m), abi.encodeCall(m.lapse, (1))));
        }
    }

    /// Sybils with one raw unit of capacity each (2 raw USDC deposited) are eligible funders: every quote's split and
    /// settlement grows with their number, and their remainders exercise the largest-remainder selection.
    function test_sybilLpsAddCost() public {
        uint256[3] memory ks = [uint256(0), 100, 1000];
        for (uint256 z; z < ks.length; ++z) {
            vm.pauseGasMetering();
            ClaimsBookModel m = new ClaimsBookModel(900_000, 12, 86_400);
            for (uint256 i = 1; i <= 10; ++i) {
                m.deposit(uint32(i), [1000 * M, 0], 0, 0);
            }
            for (uint256 i; i < ks[z]; ++i) {
                m.deposit(uint32(1000 + i), [uint256(2), 0], 0, 0);
            }
            vm.resumeGasMetering();
            _row("fund 10 honest + sybils", ks[z], _measure(address(m), abi.encodeCall(m.fund, (1, 1000 * M, T0))));
            _row("lapse", ks[z], _measure(address(m), abi.encodeCall(m.lapse, (1))));
        }
    }

    /// Lower bound for any exact per-LP materialization (ExactTouchFloor): funding and settlement at 1 .. 1,000 LPs.
    function test_exactLowerBound() public {
        uint256[5] memory sizes = [uint256(1), 10, 100, 400, 1000];
        for (uint256 z; z < sizes.length; ++z) {
            uint256 n = sizes[z];
            vm.pauseGasMetering();
            ExactTouchFloor x = new ExactTouchFloor();
            x.seed(n, 900 * M);
            vm.resumeGasMetering();
            _row("floor fund", n, _measure(address(x), abi.encodeCall(x.fund, (1, n * 100 * M, n))));
            _row("floor settle", n, _measure(address(x), abi.encodeCall(x.settle, (1, n * 100 * M, n * 110 * M, n))));
            if (n == 1) console2.log("ExactTouchFloor runtime bytes", address(x).code.length);
        }
    }

    /// Replay realization in the rational construction: gas per replayed map, with 49 open-quote slots (the largest
    /// number of simultaneously open quotes in the inspected val3 log).
    function test_replayRealizationCost() public {
        uint256[3] memory backlog = [uint256(100), 1000, 5000];
        for (uint256 z; z < backlog.length; ++z) {
            vm.pauseGasMetering();
            MapReplay r = new MapReplay();
            r.append(backlog[z], 49);
            vm.resumeGasMetering();
            _row("replay realization, maps", backlog[z], _measure(address(r), abi.encodeCall(r.realize, (0, 1000 * M))));
        }
    }

    /// Segment-tree realization in the rational construction: one dense node per O(log Q) range. Node dimension is
    /// 2 + m for m open quotes; m = 49 is the inspected val3 maximum.
    function test_denseNodeCost() public {
        uint256[4] memory ms = [uint256(2), 8, 16, 49];
        for (uint256 z; z < ms.length; ++z) {
            uint256 d = 2 + ms[z];
            DenseNode node = new DenseNode();
            _row("node write, m", ms[z], _measure(address(node), abi.encodeCall(node.write, (d))));
            uint256[] memory x = new uint256[](d);
            for (uint256 i; i < d; ++i) {
                x[i] = 1e18;
            }
            _row("node apply, m", ms[z], _measure(address(node), abi.encodeCall(node.apply_, (d, x))));
        }
    }
}
