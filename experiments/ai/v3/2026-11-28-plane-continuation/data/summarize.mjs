import assert from 'node:assert/strict';
import fs from 'node:fs';
import {matchStatistics} from '../../../../../tools/ai-gnn/match-statistics.mjs';

const dir = process.argv[2];
const read = name => JSON.parse(fs.readFileSync(dir + '/' + name));
const plan = JSON.parse(fs.readFileSync(new URL('../plan.json', import.meta.url)));
const model = read('model/manifest.json'), boards = [];
for (const [name, seed] of Object.entries(plan.match.boards)) {
  const report = read(name + '.json');
  assert.equal(report.seed, seed);
  assert.equal(report.playerMode, 'offline');
  assert.equal(report.pairsPerBoard, plan.match.pairsPerSize);
  assert.equal(report.boards.length, 1);
  const [board] = report.boards;
  assert.equal(board.kind + board.size, name);
  assert.equal(board.aModel, model.sha256);
  assert.equal(board.bModel, plan.baseModel);
  assert.equal(report.aConfig.wasmSha256, report.bConfig.wasmSha256);
  for (const config of [report.aConfig, report.bConfig]) {
    assert.equal(config.visits, plan.match.visits);
    assert.equal(config.fpu, plan.match.fpu);
  }
  assert.equal(board.games.length, plan.match.pairsPerSize * 2);
  for (let pair = 0; pair < plan.match.pairsPerSize; pair++) {
    const games = board.games.filter(g => g.pair === pair);
    assert.deepEqual(games.map(g => g.aColor), [1,2]);
    assert.deepEqual(games[0].moves.slice(0,4), games[1].moves.slice(0,4));
  }
  boards.push(board);
}
const matches = matchStatistics({boards}, {seed:plan.match.bootstrapSeed});
const passed = matches.capped === 0 && matches.pairedBootstrap?.interval95[0] > 0.5 &&
  matches.boards.every(b => b.score >= b.games / 2);
const result = {model:model.sha256, trainingGames:model.trainGames.length, validationGames:model.validationGames.length,
  trainingPositions:model.trainPositions, validationPositions:model.validationPositions, selectedEpoch:model.selectedEpoch,
  updates:model.history.reduce((n,epoch) => n + epoch.optimizerSteps, 0),
  before:model.initialSelectionMetrics, after:model.selectionMetrics, matches, qualifiesForFurtherEvaluation:passed};
fs.writeFileSync(dir + '/summary.json', JSON.stringify(result,null,2) + '\n');
