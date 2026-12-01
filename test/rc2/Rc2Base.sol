// SPDX-License-Identifier: MIT
pragma solidity 0.8.26;

import {IHooks} from "@uniswap/v4-core/src/interfaces/IHooks.sol";
import {PoolKey} from "@uniswap/v4-core/src/types/PoolKey.sol";
import {Currency} from "@uniswap/v4-core/src/types/Currency.sol";
import {PoolSwapTest} from "@uniswap/v4-core/src/test/PoolSwapTest.sol";
import {RcBase} from "../rc/RcBase.sol";
import {RuleXShard} from "../../src/rc/RuleXShard.sol";
import {FairRouter, IFairRouterFactory} from "../../src/rc2/FairRouter.sol";
import {FairShardHook} from "../../src/rc2/FairShardHook.sol";
import {PriceRiskAdapter} from "../../src/oracle/PriceRiskAdapter.sol";
import {IAggregatorV3} from "../../src/interfaces/IAggregatorV3.sol";
import {IMarketRiskAdapter} from "../../src/interfaces/IMarketRiskAdapter.sol";
import {MockAggregator} from "../utils/MockAggregator.sol";
import {MockRiskAdapter} from "../utils/MockRiskAdapter.sol";

/// @notice Shared setup for the RC2 tests, on top of the RC1 network (`RcBase`: real PoolManager, factory, shards,
///         sleeves, RC1 router): a `FairRouter`, `FairShardHook`s, and two price adapters for them:
///         - `padapter`: the G04 `PriceRiskAdapter`, unmodified, over two mock providers shaped like Unichain's
///           Chainlink and RedStone feeds (8-decimal USD legs, 0.3% / 0.5% thresholds plus 1 bp, heartbeat + 30 min)
///           and a mock sequencer uptime feed (1 h grace). Used where pricing is under test and for gas.
///         - `madapter`: a fixed reading at the RC1 test price ($3,000 per W) with zero uncertainty, so that routing
///           experiments sell exactly the same USDC amounts as the RC1 designs they are compared with.
abstract contract Rc2Base is RcBase {
    uint256 internal constant MAX_U = 20_000; // 2% uncertainty cap
    uint256 internal constant Q96 = 1 << 96;

    FairRouter internal frouter;
    FairShardHook[] internal fhooks;
    PoolKey[] internal fkeys;
    PriceRiskAdapter internal padapter;
    MockRiskAdapter internal madapter;
    MockAggregator[4] internal legs; // source 0 leg U, leg W; source 1 leg U, leg W
    MockAggregator internal seqFeed;

    function _setUpRc2() internal {
        // A realistic clock: the adapter refuses a sequencer status whose `startedAt` is 0 (malformed), which a
        // timestamp near 0 would produce.
        vm.warp(1_790_000_000);
        _setUpNetwork();
        frouter = new FairRouter(IFairRouterFactory(address(factory)), DEPTH, MIN_WEIGHT);
        delete fhooks;
        delete fkeys;
        _deployAdapters();
    }

    function _deployAdapters() internal virtual {
        (address c0, address c1) = uIs0 ? (address(tU), address(tW)) : (address(tW), address(tU));
        (uint8 d0, uint8 d1) = uIs0 ? (uint8(6), uint8(18)) : (uint8(18), uint8(6));
        for (uint256 i; i < 4; ++i) {
            legs[i] = new MockAggregator(8);
        }
        seqFeed = new MockAggregator(0);
        _setFeeds(3000e8);
        // leg0 / leg1 of a source are the currency0 / currency1 USD feeds.
        (MockAggregator a0, MockAggregator a1) = uIs0 ? (legs[0], legs[1]) : (legs[1], legs[0]);
        (MockAggregator b0, MockAggregator b1) = uIs0 ? (legs[2], legs[3]) : (legs[3], legs[2]);
        (uint256 dv0, uint256 dv1) = uIs0 ? (uint256(3100), uint256(5100)) : (uint256(5100), uint256(3100));
        padapter = new PriceRiskAdapter(
            PriceRiskAdapter.Source(
                IAggregatorV3(address(a0)), IAggregatorV3(address(a1)), dv0, dv1, 88_200, 88_200, 0, 0, 0
            ),
            PriceRiskAdapter.Source(
                IAggregatorV3(address(b0)), IAggregatorV3(address(b1)), 5100, 5100, 23_400, 23_400, 0, 0, 0
            ),
            c0,
            c1,
            d0,
            d1,
            IAggregatorV3(address(seqFeed)),
            3600,
            2
        );
        madapter = new MockRiskAdapter(c0, c1, d0, d1, bytes32("fixed"));
        // Mid: raw c1 per raw c0, Q64.96, at $3,000 per W (1e18 raw) and $1 per U (1e6 raw).
        uint256 mid = uIs0 ? Q96 * 1e18 / 3000e6 : Q96 * 3000e6 / 1e18;
        madapter.set(mid, 0, type(uint256).max);
    }

    /// @dev Sets every price leg (USD per W `wUsd8`, 8 decimals; USD per U 1.00000000) as updated now, and the
    ///      sequencer as up since two hours ago.
    function _setFeeds(int256 wUsd8) internal virtual {
        uint256 t = vm.getBlockTimestamp();
        legs[0].set(1e8, t);
        legs[1].set(wUsd8, t);
        legs[2].set(1e8, t);
        legs[3].set(wUsd8, t);
        seqFeed.setStatus(0, t > 7200 ? t - 7200 : 0);
    }

    function _addFairHook(uint256 maxLegs, uint256 maxVisits, IMarketRiskAdapter adapter, uint256 edge)
        internal
        returns (FairShardHook h)
    {
        address addr = address(uint160(HOOK_FLAGS) | (uint160(++hookSalt) << 120));
        deployCodeTo(
            "src/rc2/FairShardHook.sol:FairShardHook",
            abi.encode(manager, address(factory), frouter, adapter, maxLegs, maxVisits, MAX_U, edge, cU, cW),
            addr
        );
        h = FairShardHook(addr);
        factory.registerHook(addr);
        (Currency c0, Currency c1) = uIs0 ? (cU, cW) : (cW, cU);
        PoolKey memory k = PoolKey(c0, c1, 0, 60, IHooks(addr));
        manager.initialize(k, SQRT_PRICE_1_1);
        fhooks.push(h);
        fkeys.push(k);
    }

    function _fairSwap(uint256 hookIdx, bool inputIsW, int256 amountSpecified, bytes memory data)
        internal
        view
        returns (bytes memory)
    {
        return abi.encodeCall(
            PoolSwapTest.swap,
            (fkeys[hookIdx], _swapParams(inputIsW, amountSpecified), PoolSwapTest.TestSettings(false, false), data)
        );
    }

    /// @dev Routed sell of `aIn` raw W.
    function _fairSellCall(uint256 hookIdx, uint256 aIn) internal view returns (bytes memory) {
        return _fairSwap(hookIdx, true, -int256(aIn), abi.encode(uint256(3)));
    }

    function _fairRecycleCall(uint256 hookIdx, uint256 k, address[] memory shards, uint256 aOut)
        internal
        view
        returns (bytes memory)
    {
        return _fairSwap(hookIdx, false, int256(aOut), abi.encode(uint256(1), k, shards));
    }

    /// @dev Largest W input whose sell quote is at most `q` raw USDC (binary search on the hook's own quote), and that
    ///      quote. With `madapter` the quote equals q whenever q is a multiple of 3.
    function _aInFor(uint256 hookIdx, uint256 q) internal view returns (uint256 aIn, uint256 qq) {
        FairShardHook h = fhooks[hookIdx];
        uint256 lo;
        uint256 hi = q * 1e18 / 1000e6 + 1; // at least 3x the input needed at $3,000
        while (hi - lo > 1) {
            uint256 mid = (lo + hi) / 2;
            if (h.sellQuote(mid) <= q) lo = mid;
            else hi = mid;
        }
        aIn = lo;
        qq = h.sellQuote(lo);
    }

    /// @dev Sum of the raw W held by quote k's legs in `shards` (exact output of a full recycle).
    function _aOutOf(uint256 hookIdx, uint256 k, address[] memory shards) internal view returns (uint256 a) {
        for (uint256 i; i < shards.length; ++i) {
            (,,, uint256 p1,,) = RuleXShard(shards[i]).commitmentOf(address(fhooks[hookIdx]), k);
            a += p1;
        }
    }

    /// @dev Whether revert data contains a 4-byte selector anywhere (the PoolManager wraps hook reverts).
    function _contains(bytes memory data, bytes4 sel) internal pure returns (bool) {
        for (uint256 i; i + 4 <= data.length; ++i) {
            if (data[i] == sel[0] && data[i + 1] == sel[1] && data[i + 2] == sel[2] && data[i + 3] == sel[3]) {
                return true;
            }
        }
        return false;
    }

    /// @dev Pass spread over the given members: max pass of `fresh` members minus the minimum member pass.
    function _spread(address[] memory mem, bool[] memory fresh) internal view returns (uint256 maxFresh, uint256 minP) {
        minP = type(uint256).max;
        for (uint256 i; i < mem.length; ++i) {
            if (frouter.posOf(mem[i]) == 0) continue;
            uint256 p = frouter.passOf(mem[i]);
            if (p < minP) minP = p;
            if (fresh[i] && p > maxFresh) maxFresh = p;
        }
    }
}
