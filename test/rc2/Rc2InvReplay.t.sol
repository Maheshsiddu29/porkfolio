// SPDX-License-Identifier: MIT
pragma solidity 0.8.26;

import {console2} from "forge-std/console2.sol";
import {Rc2InvariantTest} from "./Rc2Invariant.t.sol";
import {RuleXShard} from "../../src/rc/RuleXShard.sol";

/// @notice Replays the shrunk 43-call sequence that broke the C-F invariant in the deep campaign (release gate run of
///         2026-12-01, `data/rc2/gates/invariant_deep.log`), printing every member's state after every call.
///         Diagnostic only (RC2_DIAG=true).
contract Rc2InvReplayTest is Rc2InvariantTest {
    function _dump(uint256 k, string memory fn) internal view {
        string memory l = string.concat(
            "REPLAY|",
            vm.toString(k),
            "|",
            fn,
            "|V=",
            vm.toString(frouter.minPass()),
            "|vFloor=",
            vm.toString(frouter.vFloor())
        );
        for (uint256 i; i < handler.shardCount(); ++i) {
            address s = address(handler.shards(i));
            l = string.concat(
                l,
                "|",
                vm.toString(i),
                ":",
                frouter.isActive(s) ? "A" : (frouter.posOf(s) == 0 ? "X" : "D"),
                ",p=",
                vm.toString(frouter.passOf(s)),
                ",w=",
                vm.toString(RuleXShard(s).routerWeight() / 1e6)
            );
        }
        console2.log(l);
    }

    function test_replay() public {
        if (!vm.envOr("RC2_DIAG", false)) vm.skip(true);
        handler.deposit(
            10_489_830_549_794_067_427_131_845_573_508_811_701_768_791_142_812_870_317_496_147_155,
            1_518_613_837_284_564_356_602_795_698_664_554_032_178_407_599_295_754_256_741_423_600_265_325_656,
            0
        );
        _dump(0, "deposit");
        handler.deposit(86_400, 10_936, 5594);
        _dump(1, "deposit");
        handler.routedSell(120_766_092_694_538_682_992_787_540_943_226, 3_874_243_531_186_697_622);
        _dump(2, "routedSell");
        handler.deposit(
            11,
            4327,
            37_634_968_186_267_598_292_081_125_295_684_425_995_303_372_134_734_737_727_550_885_131_554_589_658_830
        );
        _dump(3, "deposit");
        handler.routedSell(11_450, 18_083);
        _dump(4, "routedSell");
        handler.buyBack(15_000_000_000_000_000_000);
        _dump(5, "buyBack");
        handler.deposit(
            1_502_361_585_523_319_407_561_949_420_450_774_169,
            287_492_101_347_725_341,
            488_717_209_444_348_712_496_281_764
        );
        _dump(6, "deposit");
        handler.routedSell(8429, 268_435_456);
        _dump(7, "routedSell");
        handler.buyBack(1_224_714);
        _dump(8, "buyBack");
        handler.routedSell(3692, 20_000_000_000);
        _dump(9, "routedSell");
        handler.recoverExpired(2_216_132_096_809_106_430_548_832_489_464_843_160_998_265_683_551_157_845_137_305);
        _dump(10, "recoverExpired");
        handler.deposit(
            3,
            5_544_553_474_112_502_487_666_368,
            169_291_836_981_560_497_500_325_980_147_072_453_553_696_366_300_346_342_392
        );
        _dump(11, "deposit");
        handler.routedSell(172_800, 7897);
        _dump(12, "routedSell");
        handler.buyBack(18_543);
        _dump(13, "buyBack");
        handler.routedSell(293_940_953_054_390_644_389_145_247_485_805_169_152_044_959_984, 13_301_779);
        _dump(14, "routedSell");
        handler.buyBack(13_061_135_476_587_502_820_825_131_743_105_993_447_012_344);
        _dump(15, "buyBack");
        handler.buyBack(8);
        _dump(16, "buyBack");
        handler.routedSell(255, 18_088);
        _dump(17, "routedSell");
        handler.buyBack(1_004_607_391_246_900_469_633_675_988);
        _dump(18, "buyBack");
        handler.pause(2_781_747_052_979_289_521_528_368_914_882_720_806_420_318, true);
        _dump(19, "pause");
        handler.routedSell(1_507_864_024, 9);
        _dump(20, "routedSell");
        handler.recoverExpired(49_344);
        _dump(21, "recoverExpired");
        handler.pause(31, true);
        _dump(22, "pause");
        handler.routedSell(5_513_910, 124_407);
        _dump(23, "routedSell");
        handler.buyBack(1_640_699_633_082_142);
        _dump(24, "buyBack");
        handler.routedSell(82, 10_000_000_000_000);
        _dump(25, "routedSell");
        handler.recoverExpired(220_994_577_220);
        _dump(26, "recoverExpired");
        handler.routedSell(5_401_633_915_148_751_925_552_842_312_500_221_189, 8_648_513_430_748);
        _dump(27, "routedSell");
        handler.routedSell(
            66_715_823_280_555_728_584_334_516_383_348_077_604_318,
            503_019_147_161_682_970_514_950_794_140_497_143_244_246_132_914_368_658
        );
        _dump(28, "routedSell");
        handler.routedSell(1889, 1_790_000_000);
        _dump(29, "routedSell");
        handler.buyBack(12_322);
        _dump(30, "buyBack");
        handler.buyBack(1_268_228_102_032_671);
        _dump(31, "buyBack");
        handler.recoverExpired(8618);
        _dump(32, "recoverExpired");
        handler.routedSell(940_139_432_871_850_834_616_955_463_345_135_272_741_319_115_403, 18_083);
        _dump(33, "routedSell");
        handler.routedSell(2_509_802_725_587_516_792_728_145, 171_556_229_183_159_315_520_931_743_764_988_672_892_109);
        _dump(34, "routedSell");
        handler.deposit(
            87_139_666_651_379,
            2_246_881_464_576_957_275_168_179_481_923_315_579_547_584_452_483_421_468_554_185_291_535,
            153_384_387_006_618_026_156_850_578_562_945_540
        );
        _dump(35, "deposit");
        handler.pause(83_682_070_732_743_514_701_701_666_490_411_972_927_707_941_306_248_388_421_954_687_192_112, true);
        _dump(36, "pause");
        handler.recoverExpired(8_508_408_281_238_432_715_574_221_915_465);
        _dump(37, "recoverExpired");
        handler.pause(11_312_138_803_412_846_049, true);
        _dump(38, "pause");
        handler.routedSell(
            31_380_636_787_829_222_559_369_204_387_946, 2_587_443_693_829_914_009_439_920_133_980_703_318_833_835_163
        );
        _dump(39, "routedSell");
        handler.routedSell(
            53_919_893_334_301_279_590_477_378_926_893_614_584_590_455_688_566_150_490_296_284_448_767, 88_200
        );
        _dump(40, "routedSell");
        handler.routedSell(
            838_885_402_175_092,
            52_331_013_051_052_500_729_460_457_221_792_936_686_666_970_733_629_477_983_265_300_022_457_701_473_203
        );
        _dump(41, "routedSell");
        handler.buyBack(107_956_237_815_652_545_904_249_301_378_363_286_785_473_178_980_233_063_763_397_544);
        _dump(42, "buyBack");
    }
}
