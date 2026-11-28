# 平面モデルの学習データと採用評価の見直し

前回の継続学習では、比較相手がすでに学習した平面6,952局面を再び使った。ゲームID・手数を合わせ、盤特徴、合法手、教師方策、勝敗、得点、所有地、方策の学習可否を照合すると、6,952件すべてが一致した。新しい局面や教師を導入する試行ではなかった。検証損失の改善だけでは実戦での上積みを判断できない。[照合結果](data/replay.json)・[前回の学習](../2026-11-28-plane-continuation/README.md)

## 予選と独立対局

予選は3サイズ各16局。合計26/48点以上かつ各サイズ6/16点以上、全局終局で独立対局へ進む。旧条件は各サイズ50%以上に加えて、48局の段階で全体勝率の両側95%区間の下限が50%を超えることだった。前回の予選を新方式の設計に使ったため、その48局は開発結果として扱い、もとの判定記録を保持した。

以下は実測勝率ではなく設計時の感度分析。盤サイズごとの真の勝率が等しく、独立な先後交換ペアの62.5%が1勝1敗、引き分けなしと仮定した。8ペア×3サイズの予選の全結果を列挙した。独立評価の設計では最終区間を正規近似し、中間停止を含めて3万回シミュレーションした。実際の最終判定は盤サイズで層化したペア・ブートストラップを使用する。[設計条件](plan.json)・[計算方法](data/calibrate.mjs)・[数値](data/calibration.json)

| 真の勝率の仮定 | 旧予選を通過 | 新予選を通過 | 独立評価単独の通過率の近似 |
| --- | ---: | ---: | ---: |
| 50% | 2.6% | 30.2% | 2.5% |
| 55% | 12.1% | 61.3% | 82.1% |
| 60% | 36.8% | 87.4% | 99.8% |

新しい予選は互角の候補にも計算を使う。独立評価は、新しい4手のランダム開始局面を各サイズ最大108組、先後交換で合計648局。両者64訪問・FPU 1で対戦する。各サイズ16組を終えた1回だけ中間判定を行い、合計勝率47.5%未満または打ち切りありなら終了する。ここでの早期採用はない。最終条件は全局終局、全体95%区間の下限が50%超、各サイズの観測得点率が45%以上。各盤の45%は明らかな悪化を拾うための観測値の下限である。棋力を通過した候補には時間制限下の実機評価が別途必要になる。

### 旧データで学んだ候補

| 評価 | 7路 | 9路 | 11路 | 合計 |
| --- | ---: | ---: | ---: | ---: |
| 開発（前回） | 9勝7敗 | 8勝8敗 | 12勝4敗 | 29勝19敗 |
| 独立・中間 | 10勝22敗 | 14勝18敗 | 16勝16敗 | 40勝56敗 |

独立の勝率は41.7%で中間停止。計画上の残り552局を省いた。4ペアを1ファイルとして確定し、同じ計画・重み・棋譜で再実行すると完了分を検証して再利用する。全96局で合法手と終局採点を再生確認した。既存予選の各盤1ペアをONNX推論1スレッドで再実行し、従来の4スレッドと6局515手すべての着手と最終得点差が一致した。[独立評価の集計](data/matches/summary.json)

## 新しい教師データを使った修正

現行の平面モデルが学習専用シードで7・9・11路をそれぞれ12局自己対局した。各対局の4手目以降から序盤〜終盤に分散した12局面を選び、ローカルKataGoに512訪問ずつ依頼した。勝敗・得点・所有地は自己対局の終局から付与し、探索入力と合法手は棋譜から再現した。学習と検証を対局単位で分け、旧コーパスや別の新規局面と同一の入力は学習前に照合する。新規36局・432局面のうち、学習は30局360局面、検証は6局72局面。評価棋譜の転用は0局。[収集計画](data/collection.json)・[棋譜と採取箇所](data/fresh/games.json)・[教師付き局面](data/fresh/targets.jsonl.gz)

親の重み、6エポック、384更新、学習率、学習シードを前回とそろえた。更新後の検証集合2,467局面では、同じ集合上で親から候補へ、教師第一候補の一致率が32.06%から33.97%、検証損失は3.2610から3.2225に変化した。検証集合が前回と異なるため、前回候補の検証損失と直接比較しない。PyTorchからONNXへ変換した4出力の最大絶対差は0.00000382以下。[追加学習の計画](data/refresh-plan.json)・[学習記録とチェックポイント情報](data/refresh-model/manifest.json)

新候補は別の予選48局で、7路6勝10敗、9路3勝13敗、11路12勝4敗、計21勝27敗（43.75%）。予選で終了した。どちらの候補も現行モデルを上回ると確認できず、配信モデルは現行版を継続する。この2候補では開始局面が異なるため、候補同士の勝率差を新データだけの因果効果としては扱わない。[新候補の評価](data/refresh-matches/summary.json)・[重み](data/refresh-model/weights.pt)

通常の学習コマンドでも、親の学習ゲームIDと照合した件数を学習開始時とマニフェストの `parentTrainingReplay` に出力する。マニフェストがgzipで保存されたチェックポイントからも分割を引き継げる。ゲームIDが同じまま教師ラベルを更新する実験では、前述の局面単位の比較を併用する。

## 再現

この実験を登録したコミットでリポジトリ直下から実行する。独立対局は既存の成果物を検証して再開できる。自己対局の一時ファイルには未使用の出力先を指定する。新しい教師の生成には収集計画が示すKataGo実行ファイル・重み・設定が必要。保存済みの教師からの再学習ではKataGoを起動しない。

```powershell
$d = 'experiments/ai/v3/2026-11-28-plane-promotion'
$t = 'tools/ai-gnn/target/promotion-replay'
New-Item -ItemType Directory -Path $t
node "$d/data/calibrate.mjs" "$t/calibration.json"
tools/ai-gnn/.venv/Scripts/python.exe -B "$d/data/audit-replay.py" "$t/replay.json"
node tools/ai-gnn/evaluate-candidate.mjs "$d/plan.json" "$t/independent" 7

$p = Get-Content -Raw "$d/data/collection.json" | ConvertFrom-Json
foreach ($board in $p.seeds.PSObject.Properties) {
  $out = "$t/selfplay-" + $board.Name
  node tools/ai-gnn/selfplay.mjs --model $p.baseline --board $board.Name --games 12 --seed $board.Value --simulations 64 --fpu 1 --output "$out.jsonl" --report "$out.json" --require-complete
}
node tools/ai-gnn/refresh-plane-targets.mjs "$d/data/collection.json" "$t/selfplay-" "$t/new-labels"

tools/ai-gnn/.venv/Scripts/python.exe -B "$d/data/train-refresh.py" "$t/model" "$t/new-labels"
node tools/ai-gnn/test-onnx.mjs "$t/model"
node "$d/data/evaluate-refresh.mjs" "$t/model" "$t/pilot" "$t/confirmation"
```
