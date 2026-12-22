# YOKOZE RIVER NETWORK

横瀬川とその支流のネットワーク構造を、OpenStreetMap（OSM）の水路データから解析し、可視化するWebマップです。
12月 YOKOZE Atlas ハッカソンの成果物で、テーマを「YOKOZE 2070」から変更しました。

| 2D（ストレーラー次数） | 3D（支流レベル、地形つき） |
| --- | --- |
| ![2D表示](docs/images/screenshot_2d.png) | ![3D表示](docs/images/screenshot_3d.png) |

## できること

- 横瀬川の本流と支流を、**色と線幅**で表示（ストレーラー次数／支流レベルを切り替え）
- 合流地点を白い点で表示（クリックで、どの川がどの川に合流するか）
- 河川をクリックすると、**名称と算出した延長**（河川単位の合計）、本流・支流の区分、流入先を表示
- **総河川延長・支流数・合流地点数**と本流の延長を表示
- **2D／3D** の切り替え（3D は地理院の標高タイルで地形を立体表示、高さ1.6倍）

## 解析結果（`scripts/build_network.py` の出力）

| 項目 | 値 |
|---|---:|
| 総河川延長 | 70,928.6 m（70.9 km） |
| 本流（横瀬川）の延長 | 20,128.6 m（うち OSM で `name=横瀬川` の区間 18,630.8 m） |
| 支流数 | 49（名前あり 23・名前なし 26。本流に直接合流 28） |
| 合流地点数 | 49 |
| ストレーラー次数 | 最大 4（解析の下流端で 4） |
| 対象 | OSM way 124、区間 137、水源 50 |

川ごとの延長と検証結果の詳細は [data/processed/validation.md](data/processed/validation.md) にあります。
**どれも OSM に描かれた水路から算出した値で、実測値ではありません。**

## 分析対象範囲と制約

- **対象**：OSM の `waterway=river / stream` のうち、データ中の横瀬川の下流端（36.0231°N, 139.1105°E）から上流へ、共有ノードでつながる水路。荒川や、横瀬川につながらない水路は含めません
- **取得範囲**：Overpass API の bbox `35.93, 139.07, 36.02, 139.18`（YOKOZE 2070 で取得した原本を再利用）。横瀬町のメッシュの範囲に余白を加えたものです
- **下流側は未確認**：横瀬川の下流端は bbox の北の外にあり、荒川との合流点はデータに含まれていません。bbox の外を通る区間（約 1.5 km）に合流する、bbox に一切かからない水路は取得されていません。補足の取得を試みましたが、Overpass API が HTTP 502 を返したため止めました（[data/raw/SOURCES.md](data/raw/SOURCES.md)）
- **上流側**：水源 50 か所はすべて bbox の中にあり、上流側が取得範囲で切れていないことを確認しました
- **次数の意味**：ストレーラー次数と支流数は、OSM にどこまで細かく水路が描かれているかに左右されます。描かれていない沢や `ditch / drain / canal` は含まれず、実際の水文学的な次数とは一致しない場合があります
- OSM の河川名・形状・流向が正しいかは現地では確認していません。OSM の way の向きが推定した流向と逆の区間が1本あります（way 1286891587）。流向は木の構造から決めています
- 正確な流域界は作っていません（今回の範囲外）

## ストレーラー次数を採用した理由

河口を根とする木になっていることを確かめたうえで採用しました（条件つき）。

| チェック | 結果 |
|---|---:|
| 環（ループ） | 0 |
| 分流（1点から2方向へ流れ出る） | 0 |
| bbox の外にある水源 | 0 |
| 下流端が bbox 内か | いいえ（上の制約を参照） |

下流側の未確認区間に支流が入っていた場合、変わりうるのは本流の最下流部の次数だけです。上流の次数は変わりません。チェックのどれかが満たされない場合、`build_network.py` は `adopted: false` を出力し、画面はストレーラー次数を出さずに支流レベルだけを表示します。

## 解析方法

`scripts/build_network.py`（依存は pyproj だけ）が `data/raw/` の原本から `data/processed/` を作ります。

1. way を、2本以上が共有するノード（合流点）で区間に分ける
2. `name=横瀬川` の way の下流端を根とし、共有ノードでつながる区間を上流へたどる。ループ・分流・bbox の外の水源を検証する
3. 延長は、WGS84 楕円体上の測地線長（`pyproj.Geod.line_length`）の合計
4. ストレーラー次数：水源の区間を1とし、同じ次数の2本が合流したら+1、異なる次数なら大きい方を引き継ぐ
5. 河川単位：合流点から上流へ、同じ名前の枝を優先して続ける。同名の枝がなければ、名前のない枝のうち上流延長が最長のものを続ける。名前のある別の川は、別の単位として始める。本流以外の単位を「支流」と数える。支流レベルは、本流に直接入るものを1、レベル1に入るものを2、と数える
6. 合流地点：2本以上の区間が流れ込むノード（解析の下流端で長芦沢が合流する点を含む）

```sh
python3 -m venv .venv && .venv/bin/pip install -r requirements.txt
.venv/bin/python scripts/build_network.py
python3 -m http.server 8000   # http://localhost:8000/
```

## 出典・ライセンス

- **河川データ**：© OpenStreetMap contributors、[ODbL 1.0](https://opendatacommons.org/licenses/odbl/1-0/)
  - 取得日：2026-12-20（Overpass API、`timestamp_osm_base` 2026-12-20T06:51:04Z）。取得方法とクエリは [data/raw/SOURCES.md](data/raw/SOURCES.md)
  - OSM の水路の多くは、国土数値情報（河川データ、平成18年）を OSM に取り込んだものです（`source=KSJ2`）
  - `data/processed/` の河川網データは OSM の派生データベースなので、**ODbL 1.0** で提供します
- **背景・地形**：[地理院タイル](https://maps.gsi.go.jp/development/ichiran.html)（淡色地図、標高タイル dem_png）。表示時に、淡色地図は反転・無彩色化し、標高タイルは terrarium 形式に変換しています
- **地図ライブラリ**：MapLibre GL JS 5.6.0（CDN）
- **ライセンス**：コードは MIT（[LICENSE-CODE](LICENSE-CODE)）、データは ODbL、文章は CC BY 4.0（[LICENSE](LICENSE)）

## YOKOZE 2070 との関係

旧テーマの YOKOZE 2070 は削除していません。

- 元のリポジトリ：[furuhashilab/Hackathon_Dec_YudaiKato](https://github.com/furuhashilab/Hackathon_Dec_YudaiKato)（変更なし）
- このリポジトリは、YOKOZE RIVER NETWORK 用の新しいリポジトリです
- 再利用したもの：OSM 水路の原本（SHA-256 一致）、MapLibre GL JS のバージョン、地理院タイルの読み込み方
