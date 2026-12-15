from pathlib import Path

import pytest

from tests.unit.test_index_city import TILE, area, city, items, line, node, osm, stats


def test_tree_rows_and_hedges_become_row_lines(tmp_path: Path) -> None:
    nodes = [node(1, -100, 0), node(2, 100, 0), node(3, -100, 30), node(4, 100, 30), node(5, -50, 60), node(6, 50, 60),
             node(7, -80, 90), node(8, 80, 90)]
    text = osm(nodes, [(20, [1, 2], {"natural": "tree_row", "height": "14"}),
                       (21, [3, 4], {"barrier": "hedge", "height": "1.8"}),
                       (22, [5, 6], {"barrier": "fence"}),
                       (23, [7, 8], {"barrier": "hedge", "height": "40"})])
    found = area(city(tmp_path, {TILE: text}))
    rows = {r["id"]: r for r in items(found, "rows")}
    assert set(rows) == {"w20", "w21", "w23"}
    assert (rows["w20"]["k"], rows["w20"]["h"]) == ("trees", 14)
    assert (rows["w21"]["k"], rows["w21"]["h"]) == ("hedge", 1.8)
    assert rows["w23"]["k"] == "hedge" and "h" not in rows["w23"]
    start, end = line(rows["w20"])[0], line(rows["w20"])[-1]
    assert abs(end[0] - start[0]) == pytest.approx(200, abs=1)
    assert stats(found)["rows"] == 3
