"""Build comparison figures from the offline validation CSV using Matplotlib."""
import csv

import matplotlib
matplotlib.use("Agg")
import matplotlib.pyplot as plt
from matplotlib.ticker import FuncFormatter, PercentFormatter

from replay import OUT, STRATEGIES


def main() -> None:
    with (OUT / "strategy_summary.csv").open() as handle:
        rows = {(r["scenario"], r["strategy"]): r for r in csv.DictReader(handle)}

    charts = OUT / "charts"
    charts.mkdir(exist_ok=True)
    labels = ["Isolated", "Shared", "Fixed lending", "Conditional lending"]
    blue, teal, red, grey = "#245586", "#14796c", "#a24632", "#566579"
    plt.rcParams.update({"font.size": 10, "axes.spines.top": False, "axes.spines.right": False,
                         "axes.labelcolor": "#223148", "text.color": "#223148"})

    def values(scenario, field, strategies=STRATEGIES):
        return [float(rows[scenario, s][field]) for s in strategies]

    def figure(title, subtitle):
        fig, axes = plt.subplots(1, 2, figsize=(11, 4.35))
        fig.subplots_adjust(left=.08, right=.97, bottom=.20, top=.75, wspace=.33)
        fig.text(.08, .92, title, size=17, weight="bold")
        fig.text(.08, .85, subtitle, size=10, color=grey)
        fig.text(.08, .04, "Source: BACKTEST-03 counterfactual replay of pinned Unichain prints • Nov 17–Dec 1, 2026",
                 size=9, color=grey)
        for ax in axes:
            ax.set_axisbelow(True)
            ax.grid(axis="y", alpha=.2)
        return fig, axes

    def bars(ax, ticks, datasets):
        n = len(datasets)
        for i, (label, color, y) in enumerate(datasets):
            offset = .24 * (i - (n - 1) / 2)
            ax.bar([j + offset for j in range(len(ticks))], y, width=.22, label=label, color=color)
        ax.set_xticks(range(len(ticks)), ticks)
        ax.legend(frameon=False, loc="best", fontsize=8)

    def save(fig, name):
        fig.savefig(charts / f"{name}.png", dpi=150, facecolor="white")
        plt.close(fig)

    fig, (ax, bx) = figure("Which historical prints could Porkfolio fill?",
                           "Price and gas gates apply before the capacity and routing checks.")
    modes = ["band_sample_10pct", "zero_band_10pct"]
    bands = ["8,082 pips", "Zero band"]
    bars(ax, bands, [
        ("Price competitive", grey, [values(s, "price_competitive")[1] for s in modes]),
        ("Competitive and fundable", blue, [values(s, "competitive_available")[1] for s in modes]),
        ("Potential fills", teal, [values(s, "fills")[1] for s in modes]),
    ])
    ax.set_title("Shared reserve · 10% routing assumption", loc="left")
    ax.set_ylabel("Observed prints (symlog scale)")
    ax.set_yscale("symlog", linthresh=1)
    ax.set_ylim(0, 500_000)
    for j, s in enumerate(modes):
        f = int(values(s, "fills")[1])
        ax.annotate(f"{f:,}", (j + .24, max(0, f)), xytext=(0, 5), textcoords="offset points",
                    ha="center", fontsize=8, color=teal)
    bars(bx, ["Isolated", "Shared", "Fixed", "Conditional"], [
        ("8,082 pips", blue, values("band_all_eligible", "potential_fill_notional_pct")),
        ("Zero band", teal, values("zero_band_all_eligible", "potential_fill_notional_pct")),
    ])
    bx.set_title("All competitive, fundable prints routed", loc="left")
    bx.set_ylabel("Potential fills (% of observed USDC notional)")
    bx.yaxis.set_major_formatter(PercentFormatter())
    save(fig, "quote_availability_and_fill")

    fig, (ax, bx) = figure("Capital use and gas-adjusted returns",
                           "Net vs holding the same starting inventory. Equity uses the terminal ETH mark.")
    bars(ax, ["Isolated", "Shared", "Fixed", "Conditional"], [
        ("Committed to trades", blue, values("zero_band_all_eligible", "exposure_utilization_pct")),
        ("Lent principal", teal, values("zero_band_all_eligible", "lending_utilization_pct")),
    ])
    ax.set_title("Zero band · all eligible routed", loc="left")
    ax.set_ylabel("Mean share of starting USDC (symlog)")
    ax.set_yscale("symlog", linthresh=.01)
    ax.yaxis.set_major_formatter(FuncFormatter(lambda x, _: f"{x:g}%"))
    bars(bx, ["Isolated", "Shared", "Fixed", "Conditional"], [
        ("Historical median L2 gas price", teal, values("zero_band_10pct", "gas_adjusted_net_vs_hold_usdc")),
        ("2 gwei L2 gas price", red, values("zero_band_2gwei", "gas_adjusted_net_vs_hold_usdc")),
    ])
    bx.axhline(0, color=grey, linewidth=.8)
    bx.set_title("Zero band · 10% routing assumption", loc="left")
    bx.set_ylabel("Gas-adjusted net vs holding (USDC)")
    bx.set_ylim(0, max(values("zero_band_10pct", "gas_adjusted_net_vs_hold_usdc")) * 1.24)
    bx.yaxis.set_major_formatter(FuncFormatter(lambda x, _: f"{x:,.0f}"))
    save(fig, "capital_and_returns")

    fig, (ax, bx) = figure("Vault recall assumptions drive realizable lending return",
                           "The hourly series measures share conversion rates. Recall cash is modeled.")
    modes = ["band_recall_liquid", "band_sample_10pct", "band_recall_blocked"]
    cash = ["Full", "25% of sampled\nvault assets", "Zero"]
    bars(ax, cash, [
        (labels[2], blue, [values(s, "unrecalled_principal_usdc")[2] / 10**6 for s in modes]),
        (labels[3], teal, [values(s, "unrecalled_principal_usdc")[3] / 10**6 for s in modes]),
    ])
    ax.set_title("Principal still in the vault", loc="left")
    ax.set_ylabel("End-of-window principal (million USDC)")
    bars(bx, cash, [
        (labels[2], blue, [values(s, "net_excluding_unrealized_yield_usdc")[2] for s in modes]),
        (labels[3], teal, [values(s, "net_excluding_unrealized_yield_usdc")[3] for s in modes]),
    ])
    bx.axhline(0, color=grey, linewidth=.8)
    bx.set_title("Gas-adjusted net with realized yield only", loc="left")
    bx.set_ylabel("Gas-adjusted net vs holding (USDC)")
    save(fig, "recall_and_realized_return")


if __name__ == "__main__":
    main()
