# Kyokugo AI v3 開発

64 チャネル・6 ブロック、120,905 パラメータのグラフ NN と、Rust / WASM のバッチ MCTS です。[仕様](../../docs/ai/architectures/v3.md)、[再学習と診断対戦](../../experiments/ai/v3/2026-10-21-strength/README.md)、[初期検証](../../experiments/ai/v3/2026-10-21-initial/README.md) を参照してください。固定探索回数の診断で改善を確認したモデルを実験用に配置しています。以前のPUCT構成の[共通64訪問の実ブラウザー評価](../../experiments/ai/v3/2026-10-22-fixed64-strength/README.md)では、現行v2に76勝20敗でした。

## セットアップと試走

第三者ソフトウェアの出所・利用範囲は [目録](../../THIRD_PARTY.md) を参照してください。`prepare.mjs` は固定した ONNX Runtime の LICENSE / ThirdPartyNotices をローカルからコピーし、WASM のビルドは同じ Rust 配布物の標準ライブラリ告知を保存します。最小構成の Rust では `rustup component add rust-docs` が必要です。配信前に `node tools/check-third-party.mjs --prepared` で告知と実ファイルを確認できます。

目録の正本は [catalog.json](../../docs/third-party/catalog.json) です。`node tools/third-party.mjs --write` で Markdown・配信用 HTML・公開 JSON を再生成し、`node tools/third-party.mjs` で編集内容と生成結果の一致を検査します。

リポジトリのルートで実行します。Python は uv で管理します。Rust の `wasm32-unknown-unknown` ターゲットと Node.js も必要です。

```powershell
uv sync --project tools/ai-gnn --locked
npm ci --prefix tools/ai-gnn
node tools/ai-gnn/prepare.mjs
node tools/ai-gnn/build.mjs
uv run --project tools/ai-gnn python -m http.server --directory dist 8000
```

`http://localhost:8000/?ai=v3` を開きます。CPU 推論は `?ai=v3&backend=wasm`。v3指定時は初期化を待ってから着手し、初期化・実行に失敗した場合はv2へフォールバックします。通常の URL は v2 のままです。

ブラウザー版v3は標準で1手64訪問まで探索し、端末の速度による時間打ち切りは行いません。Pixel 8aの[実測結果](../../experiments/ai/v3/2026-10-22-pixel8a-visits/README.md)から、PC・スマートフォン共通で64訪問に設定しています。敗北確定時は早期パスします。`createV3AI().chooseMove(position,{maxSimulations})` で訪問数を指定でき、`budgetMs` で時間だけの探索、または訪問数との併用を選べます。時間を指定した対局では、終局判定などで根の候補手が一つに決まった時点で探索を終えます。

端末間で訪問数を揃えたまま待ち時間を調整するには、基準端末で [計測ページ](../../dist/ai-benchmark.html) を開きます。全6盤の序盤・中盤・終盤18局面をWorkerで測り、最も遅い盤のP95が300ms以内になる訪問数を候補として表示します。300ms目標に400msまでの余裕を含めるため、追加の余裕は差し引きません。計測ページは設定を変更せず、結果を自動送信しません。実機の結果を確認してから、全端末共通の `V3_DEFAULT_SIMULATIONS` を変更します。WebGPUの実機計測はHTTPSまたは端末自身のlocalhostで行います。

`prepare.mjs` は固定バージョンの ONNX Runtime Web とライセンスを `dist/vendor/onnxruntime/` に用意します。この生成ディレクトリは Git 管理外です。v3 を配信する際も事前に prepare を実行し、生成物を含めて `dist/` を配信します。推論時に外部 CDN や AI サーバーへ接続しません。

終盤の回帰テストは `node v3-tests.mjs`（WASM・敵対的な方策による全9盤の検証）と `node tools/ai-gnn/test-settled-endgame.mjs`（配信モデル・64訪問で報告棋譜を再生）で実行できます。後者は `--baseline PATH_TO_WASM` で変更前の探索と同じモデル・局面・乱数条件を比較できます。

## 初期データ生成と学習

対象は球面3種類・トーラス3種類・平面7/9/11路の全9盤です。`prepare.mjs` が全9盤の隣接関係を生成し、bootstrap生成器と自己対局、学習、対戦ツールで同じ盤種を扱えます。配信モデルはKataGoの平面盤教師と曲面の既存教材を混ぜて再学習し、全9盤の独立対戦と速度基準を通過したものです。次の候補も、全盤で独立に評価してから採用します。

```powershell
tools/ai-gnn/target/gnn-data.exe tools/ai-gnn/target/bootstrap.jsonl 20 20261021
uv run --project tools/ai-gnn python tools/ai-gnn/train.py --data tools/ai-gnn/target/bootstrap.jsonl --epochs 10 --output tools/ai-gnn/target/model
node tools/ai-gnn/test-onnx.mjs tools/ai-gnn/target/model
node tools/ai-gnn/install-model.mjs tools/ai-gnn/target/model
```

Unix では生成器名の `.exe` を省略します。数値 `20` は盤ごとの対局数です。全9盤を扱い、コミ 0 / 3.5 / 6.5 / 9.5 を巡回します。6 手目まで確率 25% で合法手をランダムに選び、教師の着手を学習ターゲットとして保持します。点数の 20 倍の手数で打ち切った局は、終局ラベルに使いません。

データは 1 行 1 局面の JSONL。特徴 ABI、盤、対局 ID、合法手、着手（または探索訪問分布）、最終勝敗・得点・所属を保存します。盤ごとに対局 ID を分割し、同じ対局を学習と検証に混在させません。各盤 2 局以上の終局データが必要です。

`train.py` は ONNX、専用 WebGPU 用の FP32 `weights.f32`、再開用 `weights.pt`、入出力の `golden.json`、学習履歴と SHA-256 を含む `manifest.json` を出力します。`--resume` は自分で生成したローカルチェックポイントを指定します。既定では CPU で実行します。

CUDA 対応 GPU がある場合は、uv の追加依存を指定して学習できます。

```powershell
uv sync --project tools/ai-gnn --extra cuda
uv run --project tools/ai-gnn --extra cuda python tools/ai-gnn/train.py --data tools/ai-gnn/target/bootstrap.jsonl --device cuda --epochs 30 --batch-size 128 --best-validation --output tools/ai-gnn/target/candidate
```

`--best-validation` は対局を分けた検証データの損失が最小だった epoch を出力します。モデル選択に使った検証値は独立した棋力評価ではありません。CPU は既定のまま利用でき、CUDA 版を使うコマンドには `--extra cuda` を付けます。

`install-model.mjs` は実験用の `dist/models/v3/` と数値照合用固定入力を更新します。通常対局のモデルを切り替える操作は行いません。

## KataGoから平面盤の方策を蒸留する

`katago-distill-*.mjs` は公式通常ネットを使う研究用パイプラインです。平面7・9・11路の教師分布を生成し、曲面6盤の既存教材と混ぜ、現行モデル・着手分布だけを変えた追加学習対照と比較します。対照も同じKataGo自己対局由来の局面・終局ラベルと共通検証目標を使うため、KataGo由来データ全体の効果を分離する比較ではありません。

依存と全9盤のtopologies.jsonを用意し、KataGo v1.18.1 OpenCLの配布フォルダを指定します。出力には新しい空のパスを使います。

```powershell
node tools/ai-gnn/katago-distill-setup.mjs --directory tools/ai-tuner/target/katago-study-new --engine-source PATH_TO_KATAGO_FOLDER
node tools/ai-gnn/katago-distill-bench.mjs tools/ai-tuner/target/katago-study-new
node tools/ai-gnn/katago-distill-plan.mjs tools/ai-tuner/target/katago-study-new
node tools/ai-gnn/katago-distill-data.mjs tools/ai-tuner/target/katago-study-new screen
node tools/ai-gnn/katago-distill-run.mjs tools/ai-tuner/target/katago-study-new
```

ベンチマーク後に局数・seed・対局分割・採用基準をplan.jsonへ固定します。教師が予備対戦基準を通過した場合だけ、96局の収集、全局面と学習テンソルの監査、比較用2モデルの学習、開発対戦、独立384局、ONNX・実ブラウザー・速度検証へ進みます。途中経過はpipeline-state.jsonと工程別ログに残ります。パイプラインは配信モデルを自動変更しません。終了後の判定とアーカイブには `katago-distill-archive.mjs` を使います。許諾文・出所は教師本体とNNを分け、生徒パッケージにもNN用告知を添えます。

`node tools/ai-gnn/test-katago-analysis.mjs` は座標・履歴・合法手・root edgeVisitsからの分布変換を検査します。`bench-search.mjs --positions FILE.json` は平面を含む固定局面で速度を比較できます。

## 自己対局からの改善

```powershell
node tools/ai-gnn/selfplay.mjs --model tools/ai-gnn/target/model --games 10 --simulations 128 --seed 20261022 --output tools/ai-gnn/target/selfplay.jsonl
uv run --project tools/ai-gnn python tools/ai-gnn/train.py --data tools/ai-gnn/target/bootstrap.jsonl tools/ai-gnn/target/selfplay.jsonl --resume tools/ai-gnn/target/model/weights.pt --output tools/ai-gnn/target/next-model
```

Node の CPU ONNX Runtime と配信 WASM の探索を組み合わせ、訪問分布を教師にします。序盤は合法手の prior に 25% の Dirichlet ノイズ（総濃度 10）を混ぜます。着手温度は最初の `min(18,N/3)` 手が 1、`N/2` 手まで 0.25、その後は最大訪問数の手です。`--board torus7` のように盤を限定できます。打ち切り局は除外します。棋力評価や過去モデルとのリーグ戦は別途必要です。

終盤の追加教材は、自己対局の敗北確定局面から合法な取り進めを作ります。各教材の根で再び敗北を証明できた場合だけパスを教師にし、枝を終局させた実際の得点・所属を付けます。派生局面は元の `gameId` を保持するため、同じ対局の枝が学習側と検証側へ分かれません。

```powershell
node tools/ai-gnn/endgame-curriculum.mjs --input tools/ai-gnn/target/selfplay.jsonl --output tools/ai-gnn/target/cleanup.jsonl --report tools/ai-gnn/target/cleanup.json --steps 8
uv run --project tools/ai-gnn --extra cuda python tools/ai-gnn/train.py --data tools/ai-gnn/target/bootstrap.jsonl tools/ai-gnn/target/selfplay.jsonl tools/ai-gnn/target/cleanup.jsonl --resume tools/ai-gnn/target/model/weights.pt --split-manifest tools/ai-gnn/target/model/manifest.json --device cuda --epochs 24 --batch-size 128 --learning-rate 0.0001 --minimum-learning-rate 0.00001 --cosine --ema-decay 0.99 --balanced --selfplay-mass 0.5 --policy-temperature 0.5 --minimum-policy-confidence 0.25 --policy-anchor tools/ai-gnn/target/model/weights.pt --policy-anchor-weight 0.5 --best-validation --output tools/ai-gnn/target/next-model
```

学習入力は JSONL と gzip を混在できます。再開時は隣の `manifest.json` の対局分割を自動で引き継ぎ、`--split-manifest` で明示もできます。`--balanced` はデータ源・盤・対局・対局の三等分を均等化し、長い対局だけが支配するのを防ぎます。特徴と教師テンソルをデバイスへ一度転送して再利用し、`--cosine` と `--ema-decay` で学習率と平均重みを管理します。検証最良の選択には更新前の重みも含めます。

低訪問数の探索分布は拡散しやすいため、`--policy-temperature` は自己対局の着手教師だけを鋭くし、`--minimum-policy-confidence` 未満の局面では着手損失だけを無効にします。勝敗・得点・所属の学習は続けます。`--policy-anchor` は旧モデルの着手分布への KL 損失で変化を抑えます。`--trainable value` は勝敗ヘッドだけを更新する比較用設定です。元の訪問分布での着手一致率・KL、勝敗 Brier、得点誤差、パス再現率を保存し、損失が下がっただけで棋力向上とは判定しません。[学習改善の実験](../../experiments/ai/v3/2026-10-22-learning/README.md) に失敗候補も記録します。

## 検証

```powershell
node v3-tests.mjs
node --experimental-vm-modules tools/ai-gnn/test-player.mjs
uv run --project tools/ai-gnn python tools/ai-gnn/test_model.py
uv run --project tools/ai-gnn --extra cuda python tools/ai-gnn/test_training.py
node tools/ai-gnn/test-selfplay.mjs
node tools/ai-gnn/test-onnx.mjs
node tools/ai-gnn/test-browser.mjs
```

学習候補は `node tools/ai-gnn/test-browser.mjs --model tools/ai-gnn/target/next-model --output tools/ai-gnn/target/candidate-browser.json` で配信モデルを変更せず検証できます。候補ディレクトリの manifest・重み・golden をテストサーバーだけで配信し、本番 Worker もその候補で動かします。

ブラウザ検証はローカルサーバーと一時プロファイルのヘッドレス Edge を起動し、Worker 内の専用 WebGPU / WASM を PyTorch の固定出力と比較します。実バッチ数・最大容量 1 / 4 / 8、交点の並べ替え、破損重み・未対応グラフからの ONNX フォールバック、全9盤での MCTS、平面盤の実局面でのGPU/CPU照合、終盤、キャンセル、実際の Worker の平面盤での v3 選択も検証します。Windows の既定 Edge パス以外では環境変数 `EDGE_PATH` を指定してください。`--output <file.json>` で環境と観測時間を保存できます。

## 推論速度の比較

```powershell
node tools/ai-gnn/bench-inference.mjs --baseline a02b26a --iterations 20 --rounds 2 --output tools/ai-gnn/target/inference-benchmark.json
```

指定コミットの推論コードをメモリ上で配信し、作業ツリーを変えずに現在の実装と比較します。全 6 盤・実バッチ 1 / 8 のアップロードと読み戻しを含む時間を計測し、各盤の異なる 8 局面の出力を native ONNX と照合します。別 Worker で逐次実行し、2 周目は実行順を逆にします。300ms の MCTS 探索数も保存します。これは処理速度の測定で、対局勝率の評価ではありません。

既存のチェックポイントに補助重みだけを追加する場合は、同じ ONNX と固定入出力の組を用意して次を実行します。

```powershell
uv run --project tools/ai-gnn --extra cuda python tools/ai-gnn/export_webgpu.py --weights experiments/ai/v3/2026-10-21-strength/data/weights.pt --directory dist/models/v3 --golden tests/fixtures/ai/v3-golden.json
```

固定出力でチェックポイントを照合してから `weights.f32` と manifest の補助情報を作ります。専用推論は転置した FP32 重みを使い、再学習や量子化は行いません。`createV3Inference({accelerator:false})` で ONNX 経路を直接比較できます。以前の形式のモデルも ONNX で動作します。[最適化の測定記録](../../experiments/ai/v3/2026-10-22-inference/README.md) を参照してください。

従来の `node tests.mjs`、`node wasm-tests.mjs`、`node search-tests.mjs`、`node ui-tests.mjs` なども継続して実行します。

## 固定予算の根の探索と速度比較

現在のアプリは同じ64訪問の中で根の最大8候補を逐次半減し、内部はPUCTで探索します。逐次半減の導入時はモデルを固定した独立192局で従来探索に117勝75敗でした。[計画・全棋譜・速度・採用結果](../../experiments/ai/v3/2026-10-25-root-halving/README.md)を保存しています。

実際の有限予算モードは browser-match.mjs の --simulations で評価できます。低レベルAPIの最初の collect(batch,remainingVisits) が全体予算を宣言します。自己対局・再解析は有限予算の逐次半減探索とFPU 1を既定にし、指定訪問数を厳守します。診断用match.mjsと残り数なしのcollect(batch)は従来PUCTです。有限予算モードのpolicyは最終候補の比較値を正規化したもので、生の訪問数はdiagnostics.rawVisitsにあります。

bench-search.mjs は同一18局面・seedで順序を交互にし、CPU/WASMとWebGPUの待ち時間・バッチ数を比較します。--a-wasm / --b-wasm、--a-model / --b-modelで候補と基準を指定でき、--outputには新しいJSONを渡します。test-browser.mjs の --wasmでも配信用ファイルに触れず候補を検証できます。

## 棋力の診断対戦

白の対蹠点コピーへの診断は [2026-10-23-antipodal](../../experiments/ai/v3/2026-10-23-antipodal/README.md) に保存しています。`node tools/ai-gnn/mirror-match.mjs --games 16 --seed 2026102301 --output tools/ai-gnn/target/antipodal.json` は空の球面3盤で現行v2・v3を黒にし、白は対蹠点が合法な限り真似します。違法なときだけ1手をv2で補い、補助手なしの成績・違法理由・棋譜の重複を別に記録します。

ブラウザーの固定訪問数で比較する場合は、実Worker・WebGPUで対戦する `browser-match.mjs --simulations` を使います。通常手は指定訪問数に厳密に一致し、敗北確定時だけ早期パスします。`--budget-ms` とは併用できません。[64訪問の評価](../../experiments/ai/v3/2026-10-22-fixed64-strength/README.md)は全6盤・先後交換96局です。

```powershell
node tools/ai-gnn/browser-match.mjs --a dist/models/v3 --b v2 --pairs 8 --simulations 64 --a-fpu 1 --seed 2026102260 --output tools/ai-gnn/target/browser-fixed64.json
```

```powershell
node tools/ai-gnn/match.mjs --a tools/ai-gnn/target/candidate --b v2 --pairs 2 --simulations 128 --seed 20261140 --output tools/ai-gnn/target/match.json
```

全9盤で同じ4手の初期配置から先後を交換します。`--b` に別のモデルディレクトリを指定すると GNN 同士でも比較できます。`--board plane7` のように盤を限定できます。全棋譜、盤別得点率、打ち切り、探索回数、計算時間などを記録します。v3 の固定探索回数と v2 の深さ 4 を比べる診断であり、ブラウザの同じ実時間での評価ではありません。

`browser-match.mjs` は両側とも現行の探索WASMを既定にします。過去の探索との比較には `--a-wasm` / `--b-wasm` を明示してください。平面盤追加前のWASMは平面盤を受け付けないため、その比較では `--board sphere3` など対象を曲面に限定します。

探索内でパスにより即勝ちできる局面と、終局の勝敗は正確な値で処理します。確定勝敗を親へ伝え、既に負けと分かった枝より未解決の枝を探索します。全6盤・両色・引き分け境界・敵対的なNN出力を使う回帰テストと、探索係数の比較は[探索改善の記録](../../experiments/ai/v3/2026-10-25-search-proof/README.md)を参照してください。モデルと標準の64訪問は維持します。

browser-match.mjs の --a-wasm と --b-wasm で両者の探索バイナリーを指定でき、配信用WASMを置き換えずに比較できます。

v3 の戦術チェックは既定で有効です。同じモデルで有無を比較する場合は `--a-tactics safe --b-tactics none` を指定します。根の特徴抽出・戦術チェックのみの開発用計測は `node tools/ai-gnn/bench-tactics.mjs` で実行できます。

相手の生き石だけで逆転不能と確認できる局面ではパスを選びます。`createV3Search().start(position,{endgame:false})` でこの判断だけを無効化できます。`node tools/ai-gnn/replay-endgame.mjs --output tools/ai-gnn/target/endgame-replay.json` は報告された実棋譜の同じ局面・モデル・seed を使い、この判断の有無を比較します。`tactics` と `endgame` は独立した開発用設定です。

## 通常局面を使う学習・選抜

[改修・学習計画](../../experiments/ai/v3/2026-10-22-learning-revision/plan.json)では、固定した重みで探索を比較してから、同一局面の教師だけを変えて学習します。`run-search-study.mjs`、`run-learning-study.mjs`、`run-second-generation.mjs`、`run-final-evaluation.mjs` はこの実験の設定・停止条件を実行し、コマンド、ハッシュ、ログ、棋譜を実験ディレクトリへ保存します。保存済みの実行記録は上書きしません。

`annotate-corpus.mjs` は対局を再生して特徴量と合法手を照合し、`decisionReason` を `normal`、`tactics-pruned`、`certified-loss` に分類します。旧 v2 教師の実着手は次の盤面から復元し、教師の推奨手と区別します。`audit-teacher-targets.mjs` と `filter-teacher-policy.mjs` は既存の根のルール制約で選べない教師の着手損失を除き、勝敗・得点・所有のラベルを保持します。

学習データの `policyEligible` は着手学習の対象を示す真偽値です。`validationPolicy` には候補間で共通の検証教師を入れます。`reanalyze.mjs` は進行度ごとに抽出した同じ局面から、元の128訪問、ノイズなし128訪問、ノイズなし512訪問の教師を生成します。第2世代は `--recipe` と `--validation-manifest` で必要な教師を指定できます。

- `--normal-training` は負け確定局面を全ての学習損失から除きます。
- `--normal-selection` は通常局面と共通教師で選抜し、旧方策へのKL正則化を選抜値に含めません。
- `--normalize-policy` は対象局面を抽出した後も、教師と自己対局の着手損失の比率を保ちます。
- `--require-validation-policy` は自己対局の検証対象に共通教師がなければ停止します。
- `--checkpoint-every 4 --best-validation` はepoch 0と4の倍数のEMAチェックポイントを保存し、その中から選びます。
- `--balance-generations --balanced` は `replayGeneration` ごとの自己対局比率を均等にします。

`match.mjs` の `--a-fpu` / `--b-fpu` は未探索手の評価を0・親の平均値・親の平均値からの減点に切り替えます。`--a-wasm` / `--b-wasm` と `--a-simulations` / `--b-simulations` で比較条件を固定できます。`browser-match.mjs` は実際のWorkerとWebGPUで同時間の対戦を行います。学習の効果は同じ探索による固定訪問数の対戦で測り、ブラウザでの動作・速度と分けて記録します。

## 探索を学習へ反映する

自己対局の着手は探索の方策から温度付きで選びます。学習する方策は探索結果75%とノイズを加える前の合法手NN事前分布25%を混ぜ、最終2候補だけへの偏りを抑えます。これは今回評価する平滑化の仮説です。旧PUCTで教材を作る場合は `--search-mode puct --fpu 0` を明示できます。過去実験の厳密な再現には各アーカイブのソースを使います。

`refresh-search-targets.mjs` は保存済みの完全な自己対局を再現し、各局・序中終盤から既定で2局面ずつ抽出します。現行モデル・64訪問・FPU 1・ノイズなしで教師を作り直し、全手順・特徴量・合法手・最終結果を照合します。既存の分割に対応するgameIdは保持します。出力は新しいパスが必要です。

```powershell
node tools/ai-gnn/refresh-search-targets.mjs --input INPUT.jsonl.gz --output tools/ai-gnn/target/refreshed.jsonl.gz --seed 2026102591
node tools/ai-gnn/test-training-search.mjs
```

`train.py --balanced --policy-surprise-fraction 0.5` は、自己対局の各世代・盤ごとの質量を保ちながら、半分を元のサンプリング、半分を `KL(探索方策 || NN事前分布)` に比例させます。教師データと検証用重みは変えず、方策対象外の局面の重点度は0です。すべて0なら元の重みを維持します。実験ではノイズを除いた再解析の値を使います。

根の比較式の評価値倍率は0.4です。[倍率の比較](../../experiments/ai/v3/2026-10-25-root-value-scale/README.md)で同じ64訪問・同じモデルの独立対戦と速度基準を通過しました。

## オフライン教師の調査

browser-match.mjs は --a-simulations / --b-simulations でプレイヤー別の固定訪問数を指定できます。--simulations は両者の既定値で、省略時に片側だけ指定すると他方は64です。--budget-msとは混用せず、v2相手の --b-simulations は使えません。報告の simulationsByPlayer と configurations に実際の予算が入り、各通常着手が予算に厳密一致することを検査します。

[教師専用AIの研究](../../experiments/ai/v3/2026-10-25-offline-teacher/README.md)に、256訪問と32候補1,024訪問の予備比較、大型Graph Transformerと蒸留教材の設計案を記録しました。予備対戦は最強の教師を証明する評価ではなく、配信ファイルを変更しません。
## 大型教師モデルをローカルで動かす

`teacher_model.py` は配信モデルと別の容量を扱います。`teacher_package.py` の `gnn` は256幅・GNN20層・5,544,713パラメータ、`hybrid` は384幅・GNN6層・Attention12層・25,222,585パラメータです。Attentionのバイアスにはグラフ距離、同じ自石の連、同じ相手石の連、同じ空点領域を使います。頂点番号に依存する位置埋め込みは使いません。

初期化は既存の重みを複製・正規化し、追加の残差分岐を恒等写像にして元の出力を保ちます。容量を増やしただけでは強くなりません。初期化直後は `untrained-bootstrap` と記録し、対局で強さを確かめる必要があります。

```powershell
& tools/ai-gnn/.venv/Scripts/python.exe tools/ai-gnn/teacher_package.py --source experiments/ai/v3/2026-10-22-learning-revision/data/round1-t0/weights.pt --output tools/ai-gnn/target/teacher-gnn --preset gnn
& tools/ai-gnn/.venv/Scripts/python.exe tools/ai-gnn/teacher_package.py --source experiments/ai/v3/2026-10-22-learning-revision/data/round1-t0/weights.pt --output tools/ai-gnn/target/teacher-hybrid --preset hybrid
node tools/ai-gnn/test-teacher-inference.mjs tools/ai-gnn/target/teacher-gnn cuda
node tools/ai-gnn/selfplay.mjs --teacher-package tools/ai-gnn/target/teacher-gnn --device cuda --simulations 4096 --games 2 --require-complete --output tools/ai-gnn/target/teacher-replay.jsonl --report tools/ai-gnn/target/teacher-replay-report.json
& tools/ai-gnn/.venv/Scripts/python.exe tools/ai-gnn/train_teacher.py --package tools/ai-gnn/target/teacher-gnn --data tools/ai-gnn/target/teacher-replay.jsonl --output tools/ai-gnn/target/teacher-trained --epochs 8 --batch-size 32 --device cuda
```

これらの出力先は新しい空ディレクトリを指定します。モデルの初期化・学習コマンドは `dist/` への出力を拒否します。`test-teacher-inference.mjs` は初期化直後のパッケージを対象に、固定fixtureとの誤差、リクエストの並行発行、エラー後の復帰、全6盤65訪問を検証します。学習済みパッケージの棋力テストではありません。

`teacher-inference.mjs` はローカルPythonプロセスへstdioでバッチを渡し、TorchのCPU/CUDAで推論します。教師パッケージのチェックサムを確認し、モデル容量に関するブラウザー側の制限から独立しています。`offline-player.mjs` の `createInference` に注入して既存WASM探索でも使えます。訪問数は明示必須で、時間上限やUI向けの待機を入れません。現WASMのノード上限は8,192なので、大きな予算を指定するときは容量も別途確認してください。4,096訪問は検証済みです。

`train_teacher.py` は既存の32入力・WDL/得点/所有権ラベルを使い、対局単位で学習と検証を分けます。盤・対局・進行度を均衡化し、epoch0を含む検証損失で選択します。結果は独立した教師パッケージと `training.json` に保存します。検証損失の改善だけで教師として採用せず、独立seedでの対局と、その教師を使った生徒の対局を別に評価します。

[同予算の探索比較と大型教師の動作検証](../../experiments/ai/v3/2026-10-25-teacher-search/README.md)に、配信を変更しない研究の結果と再現記録を保存しています。

大型教師の対戦は `match.mjs --player offline --a-teacher PACKAGE --a-device cuda --b dist/models/v3 --simulations 1024 --pairs 2 --output REPORT.json` で実行できます。相手も教師の場合は `--b-teacher PACKAGE --b-device cuda` を指定します。教師を指定した側の `--a` / `--b` は併記しません。`--a-wasm` / `--b-wasm`、プレイヤー別の訪問数も使えます。既存の `match.mjs` の既定PUCT動作は維持し、有限予算の逐次半減を使う場合は `--player offline` を明示します。固定訪問数の対戦であり、速度が等しいという意味ではありません。

[既存9,575局面を使う教師容量の比較](../../experiments/ai/v3/2026-10-25-teacher-capacity/README.md)では、同じ対局分割・4epochで小型・大型GNN・Attention併用モデルを検証しました。保存した実験用パッケージは、その記録のrestore-package.pyから復元できます。

`pooled-inference.mjs` は後段の研究データ生成用に、同じグラフの独立した推論要求を最大64局面へまとめます。各探索クライアントのバッチは最大8葉です。`createPooledV3Inference(...).createClient()` を各プレイヤーへ渡し、全プレイヤーを破棄してからプール本体をdisposeします。通常推論との全6盤のビット同値性は `node tools/ai-gnn/validate-pooled-webgpu.mjs --output NEW_REPORT.json` で検証できます。今回の192局の強さ比較には使っていません。

[4,096訪問の教師探索比較](../../experiments/ai/v3/2026-10-25-teacher-budget-4096/README.md)では、8候補・全候補を現行64訪問と各96局で比較しました。`teacher-budget-statistics.mjs` は盤ごとの黒白ペアを再標本化し、通常95%区間と2候補の比較を補正した97.5%区間を返します。

[教師データ生成と蒸留の登録計画](../../experiments/ai/plans/v3-teacher-distillation/README.md)は実行済みです。48局の自己対局と同一局面の64/4,096訪問再解析から、同容量の2生徒で教師データの効果を比較し、強教師生徒が独立対局・速度を含む全基準を通過しました。登録JSONは事前計画として保持しています。

`browser-selfplay.mjs` と `browser-reanalyze.mjs` は、固定した対局specからの集約WebGPU生成と同一局面の対応再解析を行います。`audit-distillation-data.mjs` は全対局・ラベル・対応入力を監査し、`validate_paired_training.py` は学習テンソルと分割・サンプリングを照合します。[実行記録](../../experiments/ai/v3/2026-10-25-teacher-distillation-pilot/README.md)にCLI・入力・出力・停止条件を保存しています。

## 部分学習と優先再生

`train.py --trainable policy` は着手とパスのヘッド4,482パラメータだけを学習し、盤面表現・勝敗・得点・所属の重みを固定します。`--trainable value` は従来どおり勝敗ヘッドだけ、既定の `--trainable all` は全体を学習します。部分学習には `--resume` が必要です。モデル規模と入出力ABIは変わりません。

`--refresh-policy-surprise` は、再開したモデルと教師方策のKLを学習局面だけで再計算してから優先再生に使います。`--resume`、`--balanced`、0より大きい `--policy-surprise-fraction` と併用します。検証局面を使って優先度を決めることはなく、元の教材ファイルも変更しません。学習比率、対局単位の分割、モデル選定と独立評価条件を実行前に固定してください。


## 研究に基づく補助方策と新規データの比較

--auxiliary-soft-policy は通常の着手・パス出力を複製した学習専用出力を追加する。--auxiliary-policy-temperature と --auxiliary-policy-weight で補助目標を指定し、通常のモデル選択には補助損失を含めない。係数0は対照用。書き出す推論モデルから補助出力を除き、元の120,905パラメータを保つ。選択した学習用重みは selected-training-weights.pt に別保存する。

--samples-per-epoch は --balanced と併用し、入力局面数にかかわらず更新回数を揃える。--fresh-generation-fraction は自己対局データの replayGeneration=0/1 を盤内で混合し、新規データのない盤は既存データだけを使う。全盤の重みを均等に維持し、generation balancingや優先再生とは併用しない。検証にも同じ混合を使うため、比較対照にも新規の検証局面だけを渡し、共通のsplit manifestを固定する。

[補助学習の記録](../../experiments/ai/v3/2026-10-28-research-informed-study/README.md)と[新規データ追加の計画・結果](../../experiments/ai/plans/v3-fresh-data-study/README.md)を参照。両実験の登録済み条件・入力・モデル・全ログを使い、過去の作業領域を上書きして再試行しない。

## 曲面での元モデル保持とQ教師

--curve-anchor と --curve-anchor-weight は、固定checkpointから曲面の学習局面だけの方策・勝敗・得点・所有の目標をキャッシュし、出力のずれを追加損失にする。平面と共通のモデル選択損失には適用しない。既定値0では従来どおりで、推論の出力やパラメータは増えない。

completed-q-target.mjs は、同じ根の生NN事前確率・探索Q・子訪問数・根NN勝敗値から未探索手を混合値で補完する。合法手でlog(prior)＋変換Qを正規化し、違法手の確率は0にする。通常の混合済み教師を生の事前確率として渡さない。曲面の保持と教師構成の比較は[登録計画](../../experiments/ai/plans/v3-curve-retention/README.md)を参照。

## 盤面別モデルの実験

createV3AI は通常のmanifestを読み、boardModelRoutesで盤の種類とサイズに一致するモデルを優先し、該当しない盤ではmodelRoutesの種類別設定を使う。現在は球面4に専用の学習済みモデルを使う。[学習と独立対局](../../experiments/ai/v3/2026-11-28-sphere4-expert-iteration/README.md)たとえばmodelRoutes.planeにmanifest: 'plane/manifest.json'とsha256: '64桁のモデルSHA-256'を指定する。子manifestは同じ配信元・同じディレクトリ配下に限定し、宣言されたモデルハッシュを照合する。単一モデルのmanifestは従来どおり使える。discoverModels:falseは指定モデルを直接使う比較用の指定である。

同時に保持するプレイヤーは1つとし、切替前の探索をキャンセルして完了を待ち、破棄してから次を初期化する。公開パッケージは3モデルを含む。1手の推論には120,905パラメータの1モデルを使い、標準の探索量は64訪問である。初回の平面手や盤面を変えた直後には読み込みが発生するため、通常時の探索速度と分けて測る。

NodeのcreateNodeInference(directory,{kind:'plane'})も同じ経路とハッシュを使う。経路を持つmanifestでkindを省略するとエラーにする。意図した単体モデルとの比較にはignoreRouting:trueを指定する。単体モデル側は従来どおりkindの指定が不要である。

[盤面別モデルの登録計画](../../experiments/ai/plans/v3-topology-routing/README.md)とtest-topology-routing.mjs、実Workerのtest-topology-routing-browser.mjsを参照。配信manifestへの経路追加は独立対局・通常/負荷/初期化速度の全採用条件を満たした場合だけ行う。

2026年10月29日の[盤面別切替実験](../../experiments/ai/v3/2026-10-29-topology-routing/README.md)は独立432局238勝194敗と全速度条件を通過し、ローカルv3へ反映した。平面はNewData、球・トーラスはCompletedQを使う。保存容量は2モデル分、1手の推論規模は従来のままである。

学習・再解析・対局CLIではnode-topology-inference.mjsのcreateTopologyNodeInferenceを使い、各盤面の評価前にsetKind(kind,size)を呼ぶ。manifestは現在の子モデル、bundleManifestは固定した構成全体を示す。実際に使った子モデルSHAを棋譜や教師の由来に記録する。これは逐次処理用で、推論中の切替・破棄を拒否する。

## 平面モデルの継続学習と対局評価

`evaluate-candidate.mjs PLAN OUTPUT [JOBS]` は、固定した候補と現行モデルの予選棋譜を検証し、条件を満たせば未使用のシードで独立対局を実行する。開始局面ごとに先後を交換し、中間判定は打ち切りにだけ使う。最終の棋力判定には独立対局だけを使い、時間制限下での製品評価は別に行う。候補、比較相手、探索WASM、予選棋譜と計画を固定してから実行する。中断した場合は同じ出力先で再実行すると、保存済みの対局を検証して続きから始める。独立対局は複数ジョブを各ONNXセッション1スレッドで実行する。

`refresh-plane-targets.mjs PLAN SELFPLAY_PREFIX OUTPUT` は、学習専用の完了済み自己対局から指定数の局面を取り、ローカルのKataGoで再解析する。元の特徴量、合法手、終局から計算した教師ラベルを再生検証し、新しい方策とゲーム単位の分割を出力する。学習前に旧コーパスと照合した件数も記録する。[判定条件・新規データ・実行例](../../experiments/ai/v3/2026-11-28-plane-promotion/README.md)

平面盤の再解析では各局面に手番側の探索勝率 `teacherValue.winrate` も保存する。`train.py --teacher-value-mix 0.75` を指定すると、ラベルのある学習局面の勝敗損失を探索勝率75%と終局結果25%で計算する。旧形式の局面と検証データでは終局結果を使う。既定値は0。[探索勝率を使った比較実験](../../experiments/ai/v3/2026-11-28-plane-value-teacher/README.md)

## 探索予算の指定

自己対局の `--simulations N` は訪問上限、`--budget-ms N` は各手の考慮時間（ミリ秒）です。両方を指定できます。指定なしは64訪問、時間だけの場合はPUCTで探索します。固定訪問数は比較実験を再現したいときに使います。時間を指定した棋譜には実訪問数・経過時間・終了理由を記録します。再解析では `--low-visits N` と `--high-visits N` で教師の訪問上限（既定128・512）を個別に設定でき、`--budget-ms N` を併用できます。
