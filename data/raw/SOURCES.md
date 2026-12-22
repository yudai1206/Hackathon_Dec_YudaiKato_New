# data/raw の出典

原本は取得したまま保存しています。変更・削除・上書きはしません。

## OpenStreetMap 水路（waterway=river / stream）

- 提供：© OpenStreetMap contributors
- ライセンス：ODbL 1.0（https://www.openstreetmap.org/copyright）
- ファイル：`osm_waterways_yokoze_20261220.json`（540,967 bytes、229 way）
- SHA-256：`c25c842ea0025d9f9b17e41dfe0ec024bbd627f58bc199186c43d3e7b7f398b0`
- 取得元：YOKOZE 2070（リポジトリ furuhashilab/Hackathon_Dec_YudaiKato の `data/raw/`）で取得した原本をそのまま複製（SHA-256 一致を確認）
- 取得方法：Overpass API（https://overpass-api.de/api/interpreter）に POST
- 取得日時：2026-12-20T06:51:38Z（レスポンスの timestamp_osm_base：2026-12-20T06:51:04Z）
- クエリ（bbox は横瀬町の250mメッシュ160個の範囲に約0.01°の余白を加えたもの）：

  ```
  [out:json][timeout:90];(way["waterway"~"^(river|stream)$"](35.93,139.07,36.02,139.18););out geom;
  ```

- 備考：229 way のうち 171 way は `source=KSJ2`（国土数値情報 河川データ 平成18年を OSM に取り込んだもの）。OSM 上のデータとして ODbL で扱う

## 補足取得の試み（失敗、データなし）

- 2026-12-22T03:22Z ごろ、横瀬川の下流端（36.0231°N、bbox の北の外）より先と、その付近の支流を確認するため、bbox `36.015,139.07,36.05,139.18` で同じクエリを3回送った
- 3回とも HTTP 502（サーバーの混雑）。別の取得先は探さず、取得を止めた。応答のファイルは削除した
- このため、bbox の外を通る区間に合流する水路と、荒川との合流点は未確認（README の「分析対象範囲と制約」）
