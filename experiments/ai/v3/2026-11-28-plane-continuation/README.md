# 平面盤のKataGo教師による継続学習

現行の平面モデル（NewData-r0）から、平面7・9・11路の教師局面だけを使って6エポック追加学習した。検証での教師着手との一致率と、現行モデルとの対局成績を別々に測った。[事前計画](plan.json)

## 学習と検証

学習は90局6,952局面、検証は30局2,395局面。親モデルの学習・検証のゲームIDを引き継ぎ、再分割せず、確定負けの局面を除いた。保存済みのKataGo教師の2世代を使い、新しい世代のサンプル比率を各盤で30%にした。局面数の多い大盤に偏らないよう、3サイズのサンプリング比率をそろえた。[既存の平面教師](../2026-10-27-katago-distillation/data/teacher-plane.jsonl.gz)・[追加世代の教師](../2026-10-28-fresh-data-study/data/workspace/fresh-all.jsonl.gz)

RTX 5060 Tiで、120,905パラメータすべてを更新した。1エポック当たり4,096サンプル、バッチ64、計384更新。学習率は0.00006からコサインスケジュールで下げた。評価対象は事前に固定した最終エポックの指数移動平均（係数0.99）。[学習コード](data/train.py)・[エポック別の検証記録](data/model/manifest.json)

| 検証指標 | 学習前 | 学習後 |
| --- | ---: | ---: |
| 教師と第一候補が一致 | 32.19% | 34.36% |
| 上位5手に教師の第一候補が入る割合 | 69.19% | 71.15% |
| 勝敗予測の正解率 | 75.87% | 77.04% |
| 得点差の平均絶対誤差 | 17.64目 | 17.24目 |
| 検証損失 | 3.2790 | 3.2294 |

PyTorchとエクスポートしたONNXの検証バッチで4出力を比較し、最大絶対誤差は0.00000382以下だった。再学習用チェックポイント、可変長ONNX、WebGPU用重みも保存した。[チェックポイント](data/model/weights.pt)・[モデル](data/model/model.onnx)・[教師のライセンス](data/model/KataGo-NN-LICENSE.txt)

## 現行モデルとの直接対局

各サイズで新しく生成した8通りの4手の開始局面から、それぞれ先後を交換。コミ6.5目、両者とも探索上限64訪問、FPU 1、同一の探索WASMとネイティブCPU推論を使った。確定負けが証明された場合は早期終了する。

| 盤 | 候補の勝敗 | 勝率 |
| --- | ---: | ---: |
| 平面7路 | 9勝7敗 | 56.25% |
| 平面9路 | 8勝8敗 | 50.00% |
| 平面11路 | 12勝4敗 | 75.00% |
| 合計 | 29勝19敗 | 60.42% |

全48局が終局した。盤サイズ別に先後交換ペアを再標本化した全体勝率の95%区間は **50.0〜70.8%**（10,000回）。11路で最も多く勝ち越した。次の採用評価に進む事前条件は、全局終局、各盤で勝率50%以上、全体の区間の下限が50%を上回ること。今回は下限がちょうど50%だったため、候補モデルとして保存した。[対局集計](data/summary.json)・[7路の棋譜](data/plane7.json)・[9路の棋譜](data/plane9.json)・[11路の棋譜](data/plane11.json)

## 再現

この実験を登録したコミットで、リポジトリ直下から実行する。学習先には新規ディレクトリを指定する。下記の3サイズの開局シードとペア数は事前計画に記録した。

```powershell
$d = 'experiments/ai/v3/2026-11-28-plane-continuation/data'
$out = 'tools/ai-gnn/target/plane-continuation-replay'
tools/ai-gnn/.venv/Scripts/python.exe -B "$d/train.py" "$out/model"
node tools/ai-gnn/test-onnx.mjs "$out/model"
foreach ($size in 7,9,11) {
  $seed = 2026112800 + $size
  node tools/ai-gnn/match.mjs --player offline --a "$out/model" --b dist/models/v3/plane --simulations 64 --a-fpu 1 --b-fpu 1 --pairs 8 --board "plane$size" --seed $seed --output "$out/plane$size.json"
}
node "$d/summarize.mjs" $out
```
