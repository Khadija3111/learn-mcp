---
name: monthly-sales-review
description: Prepare a company's monthly sales review. Use when the user asks for a monthly sales review, a sales recap or a month-end summary. Calls get_sales_summary then list_orders (paging with cursor), relies on the sales-chart and orders-table widgets, and writes a short narrative with three recommendations.
license: MIT
metadata:
  version: "1.2.0"
  owner: stockroom
---

# Monthly sales review

Use this playbook when someone asks for a monthly sales review, a month-end recap or "how did we do this month". Every tool already runs for the signed-in user's company (tenant context comes from the verified token, never from tool input), so never ask for or pass a company ID.

## 1. Pull the totals by month

Call `get_sales_summary` with `groupBy: "month"` and a date range covering the last 13 months, ending on the last day of the review month, and `limit: 13`. That gives the review month plus the 12 months before it so you can show direction.

The result is shown in the **Sales Chart** widget (`ui://sales-chart.html`, linked to `get_sales_summary`). Do not paste the whole series into prose; summarise the trend and point the user to the chart.

## 2. Pull the orders for the review month

Call `list_orders` with `dateFrom` and `dateTo` set to the first and last day of the review month and `limit: 50` (the maximum page size).

If the result includes `nextCursor`, call `list_orders` again with `cursor: nextCursor` and the same date range until `nextCursor` is absent or you have covered the review month. Never estimate totals from a partial first page.

The orders are shown in the **Orders Table** widget (`ui://orders-table.html`, linked to `list_orders`).

Need to identify a product? `find_products` searches product descriptions by meaning for this company only. Do not call `show_order_form` or `create_order` during a review: those are for placing a new order and need the user's confirmation.

## 3. Write the review

Write a short narrative summary (about 150 to 250 words) containing exactly three recommendations:

1. **What the numbers say** - revenue and order count for the review month, and the direction compared with the previous month. Quote only numbers returned by the tools, rounded to whole currency units. If data is missing (no orders, tool error), say so instead of estimating.
2. **What stands out** - the strongest product or customer from the `get_sales_summary` results, if any, and the largest order from `list_orders`.
3. **Three recommendations** - one sentence each, tied to a number you quoted above, phrased as suggestions the user can accept or reject.

Keep tool output out of the narrative: point the user to the Sales Chart and Orders Table widgets, and note that an empty month means no orders were recorded rather than zero demand.

## Rules

- For a monthly review, use only `get_sales_summary`, `list_orders` and `find_products`; never request another company's data and never pass an `orgId`.
- Never invent customers, products, amounts or dates.
- Keep the review short: the widgets carry the detail, your text carries the story.
