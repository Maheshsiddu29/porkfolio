import importlib.util
import sys
import unittest
from pathlib import Path

path = Path(__file__).resolve().parents[2] / "script/backtest03/replay.py"
spec = importlib.util.spec_from_file_location("historical_replay", path)
r = importlib.util.module_from_spec(spec)
sys.modules[spec.name] = r
spec.loader.exec_module(r)


class ReplayTest(unittest.TestCase):
    def test_hook_price_rounding_and_impact_cap(self):
        self.assertEqual(r.sell_quotes(11, 3, 3 * r.Q96, 10_000),
                         [("A", 11, 2), ("B", 10, 3)])
        self.assertEqual(r.recycle_quote("A", 11, 3, 3 * r.Q96, 10_000), 5)
        self.assertEqual(r.recycle_quote("B", 11, 3, 3 * r.Q96, 10_000), 5)
        limit = 47_500 * r.PIPS
        self.assertEqual(len(r.sell_quotes(10**18, limit, 3 * r.Q96, 0)), 2)
        self.assertEqual(len(r.sell_quotes(10**18, limit + 1, 3 * r.Q96, 0)), 1)

    def test_share_basis_partial_and_unavailable_recall(self):
        book = r.Book(100, 0)
        sleeve = r.Sleeve()
        self.assertTrue(sleeve.lend(100, 2_000_000, r.START, book))
        self.assertEqual(sleeve.recall(50, 3_000_000, 0, book), (0, 0))
        self.assertEqual((sleeve.shares, sleeve.principal, book.free), (50, 100, 0))
        self.assertEqual(sleeve.recall(50, 3_000_000, 61, book), (20, 60))
        self.assertEqual((sleeve.shares, sleeve.principal, sleeve.realized), (30, 60, 20))
        self.assertEqual(sleeve.recall(30, 1_000_000, 100, book), (30, 30))
        self.assertEqual((sleeve.shares, sleeve.principal, sleeve.realized, book.free), (0, 0, -10, 90))

    def run_orders(self, orders, strategy="shared", band=0, gas_price=0):
        gas = dict.fromkeys(("lend", "recall", "sell_A", "sell_B", "recycle_A",
                             "recycle_B", "recover", "base", "l1_wei"), 0)
        vault = [(r.START - 1, r.PIPS, 10**10)]
        gas["sell_A"] = gas["sell_B"] = 1_000_000
        return r.replay(orders, vault, orders[0].mid, gas, 10**15, r.Scenario("test", band, gas_price), strategy)

    def test_full_commitment_is_required_and_expiry_is_inclusive(self):
        mid = r.Q96 * 10**9
        w, u = 10**18, 999 * r.PIPS
        sell = r.Order(r.START, u, -w, 0, False, True, mid, mid)
        miss = r.Order(r.START + 5, -2 * u, w - 1, 0, False, True, mid, mid)
        at_deadline = r.Order(r.START + 600, -2 * u, w, 0, False, True, mid, mid)
        after_deadline = r.Order(r.START + 601, -2 * u, w, 0, False, True, mid, mid)
        result = self.run_orders([sell, miss, at_deadline, after_deadline])
        self.assertEqual((result["recycle_A"], result["recoveries"], result["no_executable_shape"]), (1, 0, 2))
        result = self.run_orders([sell, after_deadline])
        self.assertEqual((result["recycle_A"], result["recoveries"], result["no_executable_shape"]), (0, 1, 1))

    def test_capacity_and_routing_leave_unfilled_orders_unfunded(self):
        mid = r.Q96 * 10**9
        large = r.Order(r.START, 2_000_000 * r.PIPS, -2000 * 10**18, 0, False, True, mid, mid)
        routed_elsewhere = r.Order(r.START, 1000 * r.PIPS, -10**18, 1, False, False, mid, mid)
        shared = self.run_orders([large, routed_elsewhere])
        isolated = self.run_orders([large, routed_elsewhere], "isolated")
        missing = self.run_orders([large, routed_elsewhere], band=None)
        self.assertEqual((shared["fills"], shared["not_routed"]), (1, 1))
        self.assertEqual((isolated["fills"], isolated["capacity_refusal"], isolated["recoveries"]), (0, 1, 0))
        self.assertEqual((missing["reference_unavailable"], missing["fills"]), (2, 0))
        self.assertEqual(r.capacity(1000, 9000), 0)
        self.assertEqual(r.capacity(10000, 0), 9000)

    def test_incremental_gas_can_make_a_price_competitive_quote_uncompetitive(self):
        mid = r.Q96 * 10**9
        order = r.Order(r.START, 999 * r.PIPS, -10**18, 0, False, True, mid, mid)
        cheap = self.run_orders([order], gas_price=1_000_000_000)
        expensive = self.run_orders([order], gas_price=2_000_000_000)
        self.assertEqual((cheap["price_competitive"], cheap["fills"]), (1, 1))
        self.assertEqual((expensive["gas_uncompetitive"], expensive["fills"]), (1, 0))


if __name__ == "__main__":
    unittest.main()
