# WASMでの近傍集約と線形変換の比較

曲面用・平面用それぞれの配信済みモデルの重みを使い、6つのGNNブロックに同じ変更を加えた。再学習は行っていない。

| 方式 | 各ブロックでの変更 |
| --- | --- |
| 現行（dense） | 可変点数の隣接行列と特徴量の行列積を使う。 |
| 近傍の直接加算（sparse） | 最大4近傍をGatherで集め、辺の重みを掛けてReduceSumで合計する。近傍番号と重みの配列は盤ごとに再利用する。 |
| 線形変換の統合（packed） | 自点と近傍の特徴量を連結し、2組の学習済み重みを縦に連結した行列を1回掛ける。浮動小数点の加算順が変わる。 |

近傍の直接加算では、Gatherの出力が「バッチ数 × 点数 × 4 × 64」の中間表現になる。演算数の削減だけでは1手の短縮幅を見積もれないため、探索とWorkerへの制御返却を含めて比較した。[ONNX Gather仕様](https://onnx.ai/onnx/operators/onnx__Gather.html)

## 64訪問の着手時間

AMD Ryzen 7 3700X、Windows、単一スレッドWASM。球面・トーラス・平面の計9盤で、盤ごとに保存棋譜の初期局面、半分、4分の3の局面を復元。各方式を1回ずつウォームアップしてから、実行順を毎回入れ替えて各局面3回、計81手を測定した。すべて乱数シード17・コミ6.5・64訪問。中央値とP95は81回をまとめた順位統計量。読み込みと画面描画は計時の外に置いた。[棋譜](../2026-11-27-search-budgets/data/deep-standard.json)・[事前の採用条件](plan.json)

各セルは中央値 / P95（ms）。

| ブラウザ | 現行 | 近傍の直接加算 | 線形変換の統合 |
| --- | ---: | ---: | ---: |
| Edge 158.0.4370.45 | 98.2 / 181 | 93.8 / 172.9 | 97.2 / 184.5 |
| Playwright版Firefox 150.0.2 | 752 / 1,582 | 663 / 1,180 | 747 / 1,552 |
| 通常版Firefox 161.0 | 90 / 153 | 98 / 146 | 90 / 154 |
| 通常版Firefox（別棋譜） 161.0 | 97 / 176 | 102 / 150 | 100 / 179 |

採用条件は、4出力の最大絶対誤差0.0002以内、全局面で着手一致、全体の中央値を10%以上短縮、P95の悪化3%以内、各盤の中央値の悪化5%以内。通常版Firefoxの追試では、各盤の別棋譜（3局目）の4手目の後・半分・4分の3を使い、空盤を含む最初の27局面との重複を避けた。さらに最初と同じ局面も通常版Firefoxで測定した。

- 近傍の直接加算は、測定した4出力（着手方策・勝敗・目差・地の予測）の最大絶対差がバッチ1・8でいずれも0。探索後の着手と方策も全試行で一致した。
- Edgeでは直接加算により平面7の中央値が52.9 msから57.0 msに増えた。通常版Firefoxの別棋譜では、球面5は176 msから150 msに短縮した一方、平面7は48 msから56 msに増えた。計算量の大きい盤への効果はあるが、全盤一律の採用条件には届かなかった。
- 線形変換の統合はEdgeで4出力の最大絶対誤差が約0.000005でも、初回の27局面のうち空盤6局面で最終着手が変わった。中盤・終盤は一致した。この比較で棋力の上下は判定できない。
- Playwright版Firefox 150.0.2は直接加算で全条件を満たした。通常版161.0での結果と併せると、Playwright版の絶対時間や改善率を通常版の予測に使うには差が大きい。計測は単一PCのヘッドレスWASMで行った。WebGPU・スマートフォン実機・勝率は今回の対象外。

## 大きな盤で次に削れる計算

バッチ8の球面5で、隣接行列積6回だけのグラフはEdgeで5.22 ms、通常版Firefoxの別棋譜で5.25 ms。64×64の線形変換6回はそれぞれ2.30 msと2.50 ms、現行モデルでの方策・勝敗の推論全体は14.13 msと15.42 msだった。各グラフは12回の平均を3組測り、その中央値を取った。個別グラフにはランタイムとの入出力時間も含む。これらの時間を足して全体の内訳を推定することはできない。

次の候補は、球面5の近傍を走査しながら重み付き和を求めるWASM SIMDカーネル。今回のGather版が作る4近傍分の中間配列を省く狙いがある。専用処理の呼び出し・データ転送を含め、現行版と同じバッチ1・8の出力と1手のP95を比較する。

## 現行モデルでの4,096訪問

通常の `createV3AI().chooseMove()` で時間上限を指定せず、各盤の中盤を64訪問でウォームアップしてから2回ずつ測った。EdgeのWASMで6手すべてが4,096訪問に到達した。

| 盤 | 中盤の1手（2回の実測範囲） |
| --- | ---: |
| トーラス7 | 3.36–3.48秒 |
| 平面11 | 8.00–8.59秒 |
| 球面5 | 10.22–10.46秒 |

## 再現

リポジトリのルートで、`tools/ai-gnn` のPython環境（ONNX・NumPy）、Node依存、Edge、Playwright用Firefoxを使う。既存の記録と区別するため、新しいファイル名を渡す。実行ファイルを指定する場合、Playwright版は `FIREFOX_PATH`、通常版は `FIREFOX_RELEASE_PATH` にセットする。

```powershell
$d = "experiments/ai/v3/2026-11-28-wasm-neighbours/data"
tools/ai-gnn/.venv/Scripts/python.exe -B "$d/build.py"
node "$d/bench.mjs" edge-repeat.json edge
node "$d/bench.mjs" firefox-repeat.json firefox
node "$d/bench.mjs" release-repeat.json firefox-release screen
node "$d/bench.mjs" release-holdout.json firefox-release holdout
node "$d/bench.mjs" deep-repeat.json edge deep
node "$d/summarize.mjs" edge-repeat.json firefox-repeat.json release-repeat.json release-holdout.json
node tools/ai-tuner/check-experiments.mjs
```

[Edge生データ](data/edge.json)・[Firefox生データ](data/firefox.json)・[通常版Firefoxの同一局面](data/firefox-release-screen.json)・[通常版Firefoxの独立局面](data/firefox-release.json)・[盤別集計と採用判定](data/summary.json)・[4,096訪問の記録](data/edge-deep.json)
