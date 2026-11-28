"""uv run --project tools/ai-gnn python tools/ai-gnn/train.py --data DATA.jsonl --output DIR"""
import argparse
import copy
import gzip
import hashlib
import json
import math
from pathlib import Path
import random
import torch
from torch.nn import functional as F
from model import GraphNet, POINTS, CHANNELS, GLOBALS, HIDDEN, BLOCKS


def load_data(paths, policy_temperature=1., minimum_policy_confidence=0.):
    records = []
    for path in paths:
        opener = gzip.open if str(path).endswith('.gz') else open
        with opener(path, 'rt', encoding="utf-8") as source:
            for line in source:
                r = json.loads(line)
                if r.get("schemaVersion") != 1:
                    raise ValueError("Unsupported feature schema")
                if r.get("kind") not in ("sphere", "torus", "plane") or r.get("size") not in ({"sphere": (3, 4, 5), "torus": (7, 9, 11), "plane": (7, 9, 11)}[r["kind"]]) or not isinstance(r.get("gameId"), str):
                    raise ValueError("Invalid board or game ID")
                n = 6 * r["size"] ** 2 + 2 if r["kind"] == "sphere" else r["size"] ** 2
                x = torch.tensor(r["x"], dtype=torch.float32).reshape(n, CHANNELS)
                legal = torch.tensor(r["legal"], dtype=torch.bool)
                if n > POINTS or len(legal) != POINTS + 1 or not legal.any():
                    raise ValueError("Invalid training record")
                policy = torch.tensor(r.get("policy", []), dtype=torch.float32)
                if policy.numel() == 0:
                    policy = F.one_hot(torch.tensor(r["action"]), POINTS + 1).float()
                if policy.shape != legal.shape or not torch.isfinite(policy).all() or (policy < 0).any() or policy[~legal].sum() > 1e-6 or policy.sum() <= 0:
                    raise ValueError("Invalid policy target")
                policy /= policy.sum()
                raw_policy = policy.clone()
                selection_policy = torch.tensor(r.get('validationPolicy',raw_policy.tolist()),dtype=torch.float32)
                if selection_policy.shape != legal.shape or not torch.isfinite(selection_policy).all() or (selection_policy<0).any() or selection_policy[~legal].sum()>1e-6 or selection_policy.sum()<=0:
                    raise ValueError('Invalid common validation target')
                selection_policy /= selection_policy.sum()
                eligible = r.get('policyEligible',True)
                if not isinstance(eligible,bool):
                    raise ValueError('policyEligible must be boolean')
                policy_weight = float(eligible)
                if r.get('source') == 'selfplay':
                    policy_weight *= float(policy.max().item() >= minimum_policy_confidence)
                    policy = policy.pow(1/policy_temperature)
                    policy /= policy.sum()
                own = torch.tensor(r["ownership"], dtype=torch.long)
                if own.shape != (n,) or (own < 0).any() or (own > 2).any() or r["wdl"] not in (0, 1, 2):
                    raise ValueError("Invalid outcome target")
                global_features = torch.tensor(r["global"], dtype=torch.float32)
                if global_features.shape != (GLOBALS,) or not torch.isfinite(x).all() or not torch.isfinite(global_features).all():
                    raise ValueError("Invalid features")
                margin = float(r['score'])
                if not math.isfinite(margin) or r['wdl'] != (0 if margin > 0 else 2 if margin < 0 else 1):
                    raise ValueError('Inconsistent outcome and margin')
                owner_margin = (own == 0).sum().item() - (own == 2).sum().item() + global_features[0].item()*n
                if abs(owner_margin-margin) > 1e-4:
                    raise ValueError('Ownership and score disagree')
                # Do not retain a second copy of all features as Python float lists.
                metadata = {k:v for k,v in r.items() if k not in ('x','global','legal','policy','ownership','validationPolicy','searchDiagnostics')}
                metadata.setdefault('source', 'teacher')
                records.append(dict(record=metadata, n=n, x=F.pad(x, (0, 0, 0, POINTS-n)),
                    mask=F.pad(torch.ones(n, 1), (0, 0, 0, POINTS-n)), global_features=global_features,
                    legal=legal, policy=policy, raw_policy=raw_policy, selection_policy=selection_policy, has_validation_policy='validationPolicy' in r, policy_weight=policy_weight, own=F.pad(own, (0, POINTS-n), value=1)))
    if not records:
        raise ValueError("No data")
    return records


def split_games(records, seed, pinned=None):
    groups = {}
    for r in records:
        key = (r["record"]["kind"], r["record"]["size"])
        groups.setdefault(key, set()).add(r["record"]["gameId"])
    rng = random.Random(seed)
    validation = set()
    fixed_train = set((pinned or {}).get('trainGames', []))
    fixed_validation = set((pinned or {}).get('validationGames', []))
    if fixed_train & fixed_validation:
        raise ValueError('Pinned training and validation overlap')
    for key, ids in sorted(groups.items()):
        ids = sorted(ids)
        if len(ids) < 2:
            raise ValueError(f"Need at least two completed games per board: {key}")
        fresh = [i for i in ids if i not in fixed_train and i not in fixed_validation]
        rng.shuffle(fresh)
        chosen = {i for i in ids if i in fixed_validation}
        if fresh:
            if len(fresh) < 2 and not chosen:
                raise ValueError('Need at least two new games for a fresh split')
            chosen.update(fresh[:max(1, len(fresh)//5)])
        validation.update((key[0], key[1], i) for i in chosen)
    is_validation = lambda r: (r['record']['kind'],r['record']['size'],r['record']['gameId']) in validation
    train, validation = [r for r in records if not is_validation(r)], [r for r in records if is_validation(r)]
    if not train or not validation:
        raise ValueError('Empty training or validation partition')
    return train, validation


def sampling_weights(records, selfplay_mass=.7, balance_generations=False):
    """Equal boards, games and game thirds within each source, with a fixed source mix."""
    if balance_generations:
        domains={}
        for i,r in enumerate(records):
            source=r['record']['source']
            generation=str(r['record'].get('replayGeneration',0)) if source=='selfplay' else ''
            domains.setdefault((source,generation),[]).append(i)
        sources={k[0] for k in domains};result=[0.]*len(records)
        for (source,_),indices in domains.items():
            source_mass=1. if len(sources)==1 else selfplay_mass if source=='selfplay' else 1-selfplay_mass
            generations=sum(k[0]==source for k in domains)
            local=sampling_weights([records[i] for i in indices],selfplay_mass)
            for i,w in zip(indices,local):result[i]=source_mass*w/generations
        return result
    games = {}
    for index, item in enumerate(records):
        r = item['record']
        games.setdefault((r['source'],r['kind'],r['size'],r['gameId']), []).append(index)
    cells, phase_at, board_games = {}, {}, {}
    for key, indices in games.items():
        board_games.setdefault(key[:3], set()).add(key[3])
        for position, index in enumerate(indices):
            phase = min(2, position*3//len(indices))
            phase_at[index] = phase
            cells.setdefault((*key,phase), []).append(index)
    sources = {k[0] for k in games}
    if not sources <= {'teacher','selfplay'}:
        raise ValueError('Unknown training source')
    masses = {'selfplay':selfplay_mass,'teacher':1-selfplay_mass}
    if len(sources)==1:
        masses[next(iter(sources))] = 1.
    weights = [0.]*len(records)
    for key, indices in games.items():
        boards = sum(1 for board in board_games if board[0]==key[0])
        phases = len({phase_at[i] for i in indices})
        for index in indices:
            weights[index] = masses[key[0]] / boards / len(board_games[key[:3]]) / phases / len(cells[(*key,phase_at[index])])
    return weights


def surprise_weights(records, base, fraction):
    """Keep each source/generation/board mass, retaining at least half its base replay."""
    if not math.isfinite(fraction) or not 0 <= fraction <= .5:
        raise ValueError('Invalid surprise fraction')
    if len(base) != len(records) or any(not math.isfinite(w) or w < 0 for w in base):
        raise ValueError('Invalid base sampling weights')
    result = list(base)
    groups = {}
    for i, item in enumerate(records):
        r = item['record']
        if r['source'] == 'selfplay':
            surprise = float(r.get('policySurprise', 0.))
            if not math.isfinite(surprise) or surprise < 0:
                raise ValueError('Invalid policy surprise')
            groups.setdefault((r.get('replayGeneration', 0),r['kind'],r['size']), []).append((i,surprise if r.get('policyEligible', True) else 0.))
    for entries in groups.values():
        mass = sum(base[i] for i,_ in entries)
        surprised = sum(base[i]*v for i,v in entries)
        if surprised > 0:
            for i,v in entries:
                result[i] = (1-fraction)*base[i]+fraction*mass*base[i]*v/surprised
    return result


def read_manifest(path):
    opener = gzip.open if Path(path).suffix == ".gz" else open
    with opener(path, "rt", encoding="utf-8") as stream:
        return json.load(stream)


def parent_replay_counts(train, parent):
    if parent is None or "trainGames" not in parent:
        return None
    seen = set(parent["trainGames"])
    ids = [r["record"]["gameId"] for r in train]
    unique = set(ids)
    return dict(knownGames=len(unique & seen), newGames=len(unique - seen),
                rowsFromKnownGames=sum(g in seen for g in ids), rowsFromNewGames=sum(g not in seen for g in ids))


def dataset_summary(records):
    return {source:dict(positions=sum(r['record']['source']==source for r in records),
        games=len({r['record']['gameId'] for r in records if r['record']['source']==source}))
        for source in sorted({r['record']['source'] for r in records})}


def teacher_winrate_loss(wdl, winrate):
    logp = F.log_softmax(wdl, dim=-1)
    half_draw = logp[:, 1] - math.log(2)
    return (-winrate * torch.logaddexp(logp[:, 0], half_draw)
            - (1 - winrate) * torch.logaddexp(logp[:, 2], half_draw))


def loss_terms(logits, wdl, score, ownership, legal, target, outcome, score_target, own_target, mask, policy_weight=None, anchor=None, anchor_weight=0., teacher_value=None):
    log_probability = F.log_softmax(logits.masked_fill(~legal,-1e9),-1)
    policy = -(target*log_probability).sum(-1)
    if policy_weight is not None:
        policy = policy*policy_weight
    if anchor is not None:
        policy = policy+anchor_weight*F.kl_div(log_probability,anchor,reduction='none').sum(-1)
    value = F.cross_entropy(wdl,outcome,reduction='none')
    if teacher_value is not None:
        winrate, mix = teacher_value
        value = torch.lerp(value, teacher_winrate_loss(wdl, winrate), mix)
    points = F.smooth_l1_loss(score,score_target,reduction='none')
    own = (F.cross_entropy(ownership.transpose(1,2),own_target,reduction='none')*mask).sum(1)/mask.sum(1)
    return policy+value+.5*points+.5*own


def curve_retention_loss(output, target, legal, mask):
    logits, wdl, score, ownership = output
    policy = F.kl_div(F.log_softmax(logits.masked_fill(~legal,-1e9),-1),target['policy'],reduction='none').sum(-1)
    value = F.kl_div(F.log_softmax(wdl,-1),target['wdl'],reduction='none').sum(-1)
    points = (score-target['score']).square()
    own = (F.kl_div(F.log_softmax(ownership,-1),target['ownership'],reduction='none').sum(-1)*mask).sum(-1)/mask.sum(-1)
    return policy+value+.5*points+.5*own


def mixed_generation_weights(records, fresh_fraction):
    # Keep equal board mass; mix old/new only within boards containing fresh data.
    if not math.isfinite(fresh_fraction) or not 0 < fresh_fraction < 1:
        raise ValueError('Invalid fresh-generation fraction')
    if any(r['record']['source']!='selfplay' or r['record'].get('replayGeneration',0) not in (0,1) for r in records):
        raise ValueError('Fresh mixing requires selfplay generations0/1')
    boards={}
    for i,r in enumerate(records):
        boards.setdefault((r['record']['kind'],r['record']['size']),[]).append(i)
    result=[0.]*len(records)
    for indices in boards.values():
        old=[i for i in indices if records[i]['record'].get('replayGeneration',0)==0]
        new=[i for i in indices if records[i]['record'].get('replayGeneration',0)==1]
        if not old:
            raise ValueError('Fresh board has no legacy replay')
        for subset,mass in [(old,1-fresh_fraction if new else 1.),(new,fresh_fraction)]:
            if not subset: continue
            local=sampling_weights([records[i] for i in subset])
            for i,w in zip(subset,local):result[i]=mass*w/len(boards)
    return result


def softened_policy_target(target, legal, temperature):
    if not math.isfinite(temperature) or temperature <= 0:
        raise ValueError('Invalid auxiliary policy temperature')
    softened = target.masked_fill(~legal,0).pow(1/temperature)
    total = softened.sum(-1,keepdim=True)
    if not torch.isfinite(softened).all() or (total<=0).any():
        raise ValueError('Invalid auxiliary policy target')
    return softened/total


class Prepared:
    """Cache feature/target tensors on the training device once, rather than each step."""
    def __init__(self, items, adjacency, device, balance_generations=False):
        self.items, self.count = items, len(items)
        self.teacher_value = None
        self.auxiliary_policy_weight = 0.
        self.curve_anchor_weight, self.curve_anchor = 0., None
        self.data = {k:torch.stack([r[k] for r in items]).to(device) for k in ('x','mask','global_features','legal','policy','own')}
        self.data['raw_policy'] = torch.stack([r.get('raw_policy',r['policy']) for r in items]).to(device)
        self.data['selection_policy'] = torch.stack([r.get('selection_policy',r.get('raw_policy',r['policy'])) for r in items]).to(device)
        self.policy_weight = torch.tensor([r.get('policy_weight',1.) for r in items],device=device)
        self.policy_balanced = False
        self.normal = torch.tensor([r['record'].get('decisionReason')!='certified-loss' for r in items],device=device)
        self.eligible = torch.tensor([r['record'].get('policyEligible',True) for r in items],device=device)
        domains=[(r['record']['source'],str(r['record'].get('replayGeneration',0)) if balance_generations and r['record']['source']=='selfplay' else '') for r in items]
        self.domain_names=sorted(set(domains))
        self.domains=torch.tensor([self.domain_names.index(d) for d in domains],device=device)
        self.anchor, self.anchor_weight = None, 0.
        keys = sorted(adjacency)
        self.adjacency = torch.stack([adjacency[k] for k in keys]).to(device)
        self.boards = torch.tensor([keys.index((r['record']['kind'],r['record']['size'])) for r in items],device=device)
        self.outcome = torch.tensor([r['record']['wdl'] for r in items],device=device)
        self.score = torch.tensor([r['record']['score']/r['n'] for r in items],device=device)
        self.n = torch.tensor([r['n'] for r in items],device=device)
        self.indices = torch.arange(len(items),device=device)

    def forward(self, model, indices):
        d = {k:v[indices] for k,v in self.data.items()}
        inputs = (d['x'],self.adjacency[self.boards[indices]],d['mask'],d['global_features'])
        if self.auxiliary_policy_weight:
            output, auxiliary = model.forward_with_aux(*inputs)
        else:
            output = model(*inputs)
        loss = loss_terms(*output,d['legal'],d['policy'],self.outcome[indices],self.score[indices],d['own'],d['mask'].squeeze(-1),
            self.policy_weight[indices],None if self.anchor is None else self.anchor[indices],
            self.anchor_weight*self.policy_weight[indices] if self.policy_balanced else self.anchor_weight,
            teacher_value=None if self.teacher_value is None else self.teacher_value[:, indices])
        if self.auxiliary_policy_weight:
            auxiliary_loss = -(d['soft_policy']*F.log_softmax(auxiliary.masked_fill(~d['legal'],-1e9),-1)).sum(-1)
            loss = loss+self.auxiliary_policy_weight*self.policy_weight[indices]*auxiliary_loss
        if self.curve_anchor_weight:
            target = {k:v[indices] for k,v in self.curve_anchor.items()}
            loss = loss+self.curve_anchor_weight*self.curve_mask[indices]*curve_retention_loss(output,target,d['legal'],d['mask'].squeeze(-1))
        return loss, output, d

    def configure_teacher_value(self, fraction):
        if not 0 <= fraction <= 1:
            raise ValueError('Teacher value mix must be between 0 and 1')
        self.teacher_value = None
        if not fraction:
            return 0
        rates, mixes = [], []
        labeled = 0
        for item in self.items:
            record = item['record']
            if 'teacherValue' in record:
                label = record['teacherValue']
                rate = label.get('winrate') if isinstance(label, dict) else None
                if type(rate) not in (int, float) or not 0 <= rate <= 1 or label.get('perspective') != 'side-to-move':
                    raise ValueError(f"Invalid teacherValue for game {record['gameId']}")
                rates.append(rate)
                mixes.append(fraction)
                labeled += 1
            else:
                rates.append(0.)
                mixes.append(0.)
        if not labeled:
            raise ValueError('Teacher value mixing requires labeled training positions')
        self.teacher_value = torch.tensor([rates, mixes], device=self.indices.device, dtype=torch.float32)
        return labeled

    def configure_soft_policy(self, temperature, weight):
        if not math.isfinite(weight) or weight < 0:
            raise ValueError('Invalid auxiliary policy weight')
        self.data['soft_policy'] = softened_policy_target(self.data['policy'],self.data['legal'],temperature)
        self.auxiliary_policy_weight = weight

    @torch.no_grad()
    def cache_curve_anchor(self, teacher, batch_size, weight):
        if not math.isfinite(weight) or weight < 0:
            raise ValueError('Invalid curve anchor weight')
        self.curve_anchor_weight = weight
        if not weight:
            return
        teacher.eval()
        self.curve_mask = torch.tensor([r['record']['kind']!='plane' for r in self.items],device=self.indices.device,dtype=torch.float32)
        selected = self.indices[self.curve_mask.bool()]
        if not len(selected):
            raise ValueError('Curve anchor requires curved training roots')
        self.curve_anchor = dict(policy=torch.zeros_like(self.data['policy']),
            wdl=torch.zeros(self.count,3,device=self.indices.device),score=torch.zeros_like(self.score),
            ownership=torch.zeros(self.count,POINTS,3,device=self.indices.device))
        for start in range(0,len(selected),batch_size):
            ix = selected[start:start+batch_size]
            logits,wdl,score,own = teacher(self.data['x'][ix],self.adjacency[self.boards[ix]],self.data['mask'][ix],self.data['global_features'][ix])
            self.curve_anchor['policy'][ix] = F.softmax(logits.masked_fill(~self.data['legal'][ix],-1e9),-1)
            self.curve_anchor['wdl'][ix] = F.softmax(wdl,-1)
            self.curve_anchor['score'][ix] = score
            self.curve_anchor['ownership'][ix] = F.softmax(own,-1)

    @torch.no_grad()
    def refresh_surprise(self, model, batch_size):
        model.eval()
        values = torch.zeros(self.count, device=self.indices.device)
        for start in range(0, self.count, batch_size):
            ix = self.indices[start:start+batch_size]
            _, (logits, _, _, _), d = self.forward(model, ix)
            log_probability = F.log_softmax(logits.masked_fill(~d['legal'], -1e9), -1)
            values[ix] = F.kl_div(log_probability, d['raw_policy'], reduction='none').sum(-1).clamp_min(0)
        if not torch.isfinite(values).all():
            raise ValueError('Nonfinite refreshed policy surprise')
        for item, value in zip(self.items, values.cpu().tolist()):
            item['record']['policySurprise'] = value
        return values.cpu().tolist()

    def normalized_policy_weights(self, weights, indices, eligible):
        mass = torch.ones(self.count,device=self.indices.device) if weights is None else torch.tensor(weights,device=self.indices.device)
        result = torch.zeros(self.count,device=self.indices.device)
        for domain, name in enumerate(self.domain_names):
            ix = indices[self.domains[indices]==domain]
            if not len(ix):
                continue
            denominator = (mass[ix]*eligible[ix]).sum()
            if denominator<=0:
                raise ValueError(f'No policy-eligible positions in domain {name}')
            result[ix] = eligible[ix]*mass[ix].sum()/denominator
        return result

    def balance_policy(self, weights):
        self.policy_weight = self.normalized_policy_weights(weights,self.indices,self.policy_weight)
        self.policy_balanced = True

    def group_metrics(self, model, batch_size, weights=None):
        groups = {}
        for i,r in enumerate(self.items):
            if r['record'].get('decisionReason')=='certified-loss':
                continue
            m=r['record'];ply=m.get('ply',round(r['global_features'][5].item()*2*r['n']))
            phase='opening' if ply<r['n']/2 else 'middle' if ply<r['n'] else 'late'
            for key in ['source/'+m['source'],'board/'+m['kind']+str(m['size']),'phase/'+phase,'game/'+m['kind']+str(m['size'])+'/'+m['gameId']]:
                groups.setdefault(key,[]).append(i)
        result={}
        for key,selected in groups.items():
            subset=torch.zeros(self.count,dtype=torch.bool,device=self.indices.device);subset[selected]=True
            if not self.eligible[subset].any():
                continue
            result[key]=self.evaluate(model,batch_size,weights,subset,common=True)
            result[key]['games']=len({self.items[i]['record']['gameId'] for i in selected})
        return result

    @torch.no_grad()
    def anchor_policy(self, teacher, batch_size, weight):
        teacher.eval();self.anchor = torch.empty_like(self.data['policy']);self.anchor_weight = weight
        for start in range(0,self.count,batch_size):
            ix = self.indices[start:start+batch_size]
            logits = teacher(self.data['x'][ix],self.adjacency[self.boards[ix]],self.data['mask'][ix],self.data['global_features'][ix])[0]
            self.anchor[ix] = F.softmax(logits.masked_fill(~self.data['legal'][ix],-1e9),-1)

    @torch.no_grad()
    def evaluate(self, model, batch_size, weights=None, subset=None, common=False):
        model.eval()
        indices = self.indices if subset is None else self.indices[subset]
        if common:
            indices = indices[self.normal[indices]]
        if not len(indices):
            raise ValueError('No evaluation positions')
        mass = torch.ones(self.count,device=self.indices.device) if weights is None else torch.tensor(weights,device=self.indices.device)
        mass = mass/mass[indices].sum()
        policy_scale = self.normalized_policy_weights(weights,indices,self.eligible.float()) if common else None
        totals = torch.zeros(14,device=self.indices.device)
        for start in range(0,len(indices),batch_size):
            ix = indices[start:start+batch_size]
            losses, (logits,wdl,score,own), d = self.forward(model,ix)
            ranked = logits.masked_fill(~d['legal'],-1e9).topk(5,-1).indices
            target = d['selection_policy'] if common else d['raw_policy']
            keep = self.eligible[ix] if common else torch.ones(len(ix),dtype=torch.bool,device=ix.device)
            targets = target.argmax(-1)
            if common:
                losses = loss_terms(logits,wdl,score,own,d['legal'],target,self.outcome[ix],self.score[ix],d['own'],d['mask'].squeeze(-1),policy_scale[ix])
            probability = F.softmax(wdl,-1)
            entropy = -(target*target.clamp_min(1e-30).log()).sum(-1)
            ce = -(target*F.log_softmax(logits.masked_fill(~d['legal'],-1e9),-1)).sum(-1)
            totals += torch.stack([(losses*mass[ix]).sum(),losses.sum(),((ranked[:,0]==targets)&keep).sum(),
                ((ranked==targets[:,None]).any(-1)&keep).sum(),((ce-entropy)*keep).sum(),(wdl.argmax(-1)==self.outcome[ix]).sum(),
                ((probability-F.one_hot(self.outcome[ix],3))**2).sum(),((score-self.score[ix]).abs()*self.n[ix]).sum(),
                (((own.argmax(-1)==d['own'])*d['mask'].squeeze(-1)).sum(-1)/self.n[ix]).sum(),
                ((ranked[:,0]==160)&(targets==160)&keep).sum(),((targets==160)&keep).sum(),
                ((ranked[:,0]==160)&keep).sum(),keep.sum(),F.cross_entropy(wdl,self.outcome[ix],reduction='sum')])
        if not torch.isfinite(totals).all():
            raise ValueError('Nonfinite validation metrics')
        t = totals.cpu().tolist();n = len(indices)
        return dict(loss=t[0],unweightedLoss=t[1]/n,policyTop1=t[2]/max(1,t[12]),policyTop5=t[3]/max(1,t[12]),policyKL=t[4]/max(1,t[12]),
            wdlAccuracy=t[5]/n,wdlBrier=t[6]/n,wdlCE=t[13]/n,scoreMAE=t[7]/n,ownershipAccuracy=t[8]/n,
            passRecall=t[9]/max(1,t[10]),passPrecision=t[9]/max(1,t[11]),positions=n,policyPositions=int(t[12]))


def batch(items, adjacency):
    return [torch.stack([r[key] for r in items]) for key in ("x",)] + [
        torch.stack([adjacency[(r["record"]["kind"], r["record"]["size"])] for r in items]),
        torch.stack([r["mask"] for r in items]), torch.stack([r["global_features"] for r in items])]


def loss_for(model, items, adjacency):
    device = next(model.parameters()).device
    logits, wdl, score, ownership = model(*(t.to(device) for t in batch(items, adjacency)))
    legal = torch.stack([r["legal"] for r in items]).to(device)
    target = torch.stack([r["policy"] for r in items]).to(device)
    policy_loss = -(target * F.log_softmax(logits.masked_fill(~legal, -1e9), -1)).sum(-1).mean()
    value_loss = F.cross_entropy(wdl, torch.tensor([r["record"]["wdl"] for r in items],device=device))
    score_target = torch.tensor([r["record"]["score"]/r["n"] for r in items], dtype=torch.float32,device=device)
    if not torch.isfinite(score_target).all():
        raise ValueError("Nonfinite score")
    score_loss = F.smooth_l1_loss(score, score_target)
    own_target = torch.stack([r["own"] for r in items]).to(device)
    mask = torch.stack([r["mask"].squeeze(-1) for r in items]).to(device)
    own_loss = (F.cross_entropy(ownership.transpose(1, 2), own_target, reduction="none") * mask).sum(1)/mask.sum(1)
    return policy_loss + value_loss + 0.5 * score_loss + 0.5 * own_loss.mean()


def prediction_metrics(model, items, adjacency):
    device = next(model.parameters()).device
    logits, wdl, _, _ = model(*(t.to(device) for t in batch(items, adjacency)))
    legal = torch.stack([r["legal"] for r in items]).to(device)
    targets = torch.stack([r["policy"] for r in items]).to(device).argmax(-1)
    ranked = logits.masked_fill(~legal, -1e9).topk(5, -1).indices
    outcomes = torch.tensor([r["record"]["wdl"] for r in items],device=device)
    return dict(policyTop1=(ranked[:,0]==targets).sum().item(),
                policyTop5=(ranked==targets[:,None]).any(-1).sum().item(),
                wdlAccuracy=(wdl.argmax(-1)==outcomes).sum().item())


def export(model, directory, examples, adjacency, metadata):
    directory.mkdir(parents=True, exist_ok=True)
    model.eval()
    inputs = batch(examples[:2], adjacency)
    # Export with a shared adjacency input: all leaves within a search use the same board.
    inputs[1] = inputs[1][:1]
    names = ["x", "adjacency", "mask", "global_features"]
    outputs = ["policy", "wdl", "score", "ownership"]
    model_path = directory / "model.onnx"
    with torch.no_grad():
        torch.onnx.export(model, tuple(inputs), str(model_path), input_names=names, output_names=outputs,
            dynamic_axes={name: {0: "batch"} for name in names + outputs if name != "adjacency"},
            opset_version=17, dynamo=False, external_data=False)
        expected = model(*inputs)
    import onnx
    onnx.checker.check_model(onnx.load(str(model_path)))
    metadata.update(dict(architecture="v3", featureVersion=1, points=POINTS, channels=CHANNELS,
        globals=GLOBALS, hidden=HIDDEN, blocks=BLOCKS,
        parameters=sum(p.numel() for p in model.parameters()),
        model="model.onnx", sha256=hashlib.sha256(model_path.read_bytes()).hexdigest(),
        status="experimental", accepted=False))
    from export_compact import export_compact
    metadata["compact"] = export_compact(model_path, directory / "compact.onnx")
    from export_webgpu import export_webgpu
    export_webgpu(model, directory, metadata)
    (directory / "manifest.json").write_text(json.dumps(metadata, indent=2)+"\n", encoding="utf-8", newline="\n")
    golden = dict(inputs={k:dict(shape=list(v.shape), data=v.flatten().tolist()) for k,v in zip(names,inputs)},
                  outputs={k:dict(shape=list(v.shape), data=v.flatten().tolist()) for k,v in zip(outputs,expected)})
    (directory / "golden.json").write_text(json.dumps(golden)+"\n", encoding="utf-8", newline="\n")
    torch.save(model.state_dict(), directory / "weights.pt")
    return metadata


def configure_trainable(model, mode):
    if mode not in ('all', 'value', 'policy'):
        raise ValueError('Unknown trainable mode')
    for name, parameter in model.named_parameters():
        parameter.requires_grad_(mode == 'all' or
            mode == 'value' and name.startswith('value.') or
            mode == 'policy' and name.startswith(('policy.', 'passing.')))
    return sum(p.numel() for p in model.parameters() if p.requires_grad)


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("--data", nargs="+", required=True)
    parser.add_argument("--topologies", default="tools/ai-gnn/target/topologies.json")
    parser.add_argument("--output", default="tools/ai-gnn/target/model")
    parser.add_argument("--epochs", type=int, default=10)
    parser.add_argument("--batch-size", type=int, default=32)
    parser.add_argument("--seed", type=int, default=20261021)
    parser.add_argument("--resume", help="A trusted local weights.pt checkpoint")
    parser.add_argument("--device", choices=("cpu", "cuda", "auto"), default="cpu")
    parser.add_argument("--learning-rate", type=float, default=1e-3)
    parser.add_argument("--best-validation", action="store_true", help="Export the epoch with the lowest validation loss")
    parser.add_argument('--split-manifest', help='Preserve train/validation game IDs from a previous model')
    parser.add_argument('--balanced', action='store_true', help='Balance source, board, game and game thirds')
    parser.add_argument('--selfplay-mass', type=float, default=.7)
    parser.add_argument('--cosine', action='store_true')
    parser.add_argument('--minimum-learning-rate', type=float, default=3e-5)
    parser.add_argument('--ema-decay', type=float, default=0.)
    parser.add_argument('--policy-temperature', type=float, default=1.)
    parser.add_argument('--minimum-policy-confidence', type=float, default=0.)
    parser.add_argument('--policy-anchor', help='Trusted frozen policy checkpoint used to limit policy drift')
    parser.add_argument('--policy-anchor-weight', type=float, default=0.)
    parser.add_argument('--trainable', choices=('all','value','policy'), default='all', help='Freeze other tensors for value-only or policy/passing-only learning')
    parser.add_argument('--teacher-value-mix', type=float, default=0.,
                        help='Fraction of the WDL loss from searched side-to-move winrates on labeled training rows')
    parser.add_argument('--normal-training',action='store_true',help='Exclude certified-loss roots from all training heads')
    parser.add_argument('--normal-selection',action='store_true',help='Use common targets on normal positions, excluding policy anchor, for selection')
    parser.add_argument('--normalize-policy',action='store_true',help='Maintain source policy mass when only a subset is eligible')
    parser.add_argument('--checkpoint-every',type=int,default=0,help='Save EMA checkpoints and select only these epochs plus epoch zero')
    parser.add_argument('--balance-generations',action='store_true',help='Equal selfplay generation mass within the selfplay source')
    parser.add_argument('--require-validation-policy',action='store_true',help='Require explicit common policy targets for eligible selfplay validation roots')
    parser.add_argument('--policy-surprise-fraction',type=float,default=0.,help='Within-domain training replay fraction proportional to policy surprise; maximum 0.5')
    parser.add_argument('--refresh-policy-surprise',action='store_true',help='Compute training-only policy surprise from the frozen resumed model before weighting replay')
    parser.add_argument('--auxiliary-soft-policy',action='store_true',help='Add training-only heads initialized from the resumed policy/passing heads')
    parser.add_argument('--auxiliary-policy-temperature',type=float,default=4.)
    parser.add_argument('--auxiliary-policy-weight',type=float,default=0.)
    parser.add_argument('--samples-per-epoch',type=int,help='Fixed balanced sample count per epoch, independent of corpus size')
    parser.add_argument('--fresh-generation-fraction',type=float,help='Within-board generation1 fraction, retaining original board mass')
    parser.add_argument('--curve-anchor',help='Trusted frozen checkpoint for curve-only output retention during training')
    parser.add_argument('--curve-anchor-weight',type=float,default=0.)
    args = parser.parse_args()
    if not math.isfinite(args.curve_anchor_weight) or args.curve_anchor_weight<0 or (args.curve_anchor_weight and not args.curve_anchor):
        parser.error('Curve retention requires a checkpoint and finite nonnegative weight')
    if args.samples_per_epoch is not None and (not args.balanced or args.samples_per_epoch<1):
        parser.error('Fixed samples per epoch requires --balanced and a positive count')
    if args.fresh_generation_fraction is not None and (not args.balanced or args.balance_generations or args.policy_surprise_fraction or not math.isfinite(args.fresh_generation_fraction) or not 0<args.fresh_generation_fraction<1):
        parser.error('Fresh mixing requires --balanced, fraction in (0,1), no generation balancing or surprise weighting')
    if not math.isfinite(args.auxiliary_policy_temperature) or args.auxiliary_policy_temperature<=0 or not math.isfinite(args.auxiliary_policy_weight) or args.auxiliary_policy_weight<0:
        parser.error('Invalid auxiliary policy temperature or weight')
    if args.auxiliary_policy_weight and not args.auxiliary_soft_policy:
        parser.error('Auxiliary weight requires --auxiliary-soft-policy')
    if args.auxiliary_soft_policy and args.trainable!='all':
        parser.error('Auxiliary policy currently requires --trainable all')
    if args.refresh_policy_surprise and (not args.resume or not args.policy_surprise_fraction):
        parser.error('Refreshed surprise requires a resumed model and nonzero surprise fraction')
    if not math.isfinite(args.policy_surprise_fraction) or not 0 <= args.policy_surprise_fraction <= .5 or (args.policy_surprise_fraction and not args.balanced):
        parser.error('Surprise weighting requires --balanced and fraction in [0,0.5]')
    if args.balance_generations and not args.balanced:
        parser.error('--balance-generations requires --balanced')
    if args.epochs < 1 or args.batch_size < 1 or not 0 < args.selfplay_mass < 1 or not 0 <= args.ema_decay < 1 or args.checkpoint_every<0:
        parser.error("Invalid epochs, batch size, mixture or EMA decay")
    if args.learning_rate <= 0 or args.minimum_learning_rate <= 0 or (args.cosine and args.minimum_learning_rate > args.learning_rate):
        parser.error('Invalid learning rate range')
    if args.policy_temperature <= 0 or not 0 <= args.minimum_policy_confidence <= 1 or args.policy_anchor_weight < 0 or (args.policy_anchor_weight and not args.policy_anchor):
        parser.error('Invalid policy supervision settings')
    parent_manifest = None
    if args.resume:
        for name in ("manifest.json", "manifest.json.gz"):
            previous = Path(args.resume).with_name(name)
            if previous.is_file():
                parent_manifest = read_manifest(previous)
                if not args.split_manifest:
                    args.split_manifest = str(previous)
                break
    torch.set_num_threads(4)
    torch.manual_seed(args.seed)
    device = "cuda" if args.device == "auto" and torch.cuda.is_available() else args.device
    if device == "auto":
        device = "cpu"
    if device == "cuda" and not torch.cuda.is_available():
        parser.error("CUDA unavailable; use uv sync --project tools/ai-gnn --extra cuda")
    rng = random.Random(args.seed)
    model = GraphNet()
    if args.resume:
        model.load_state_dict(torch.load(args.resume, weights_only=True))
    if args.trainable!='all' and not args.resume:
        parser.error('Head-only learning requires a trained checkpoint')
    if args.auxiliary_soft_policy:
        model.enable_soft_policy()
    configure_trainable(model,args.trainable)
    model.to(device)
    records = load_data(args.data,args.policy_temperature,args.minimum_policy_confidence)
    if args.normal_training or args.normal_selection:
        if any(r['record'].get('decisionReason') not in ('normal','tactics-pruned','certified-loss') for r in records):
            raise ValueError('Normal-only learning requires replay-classified decisionReason on every row')
    if args.normal_training:
        records = [r for r in records if r['record'].get('decisionReason')!='certified-loss']
    pinned = read_manifest(args.split_manifest) if args.split_manifest else None
    train, validation = split_games(records, args.seed, pinned)
    if args.require_validation_policy and any(r['record']['source']=='selfplay' and r['record'].get('policyEligible',True) and not r['has_validation_policy'] for r in validation):
        raise ValueError('Selfplay validation root is missing its explicit common policy target')
    data_sources = dict(train=dataset_summary(train),validation=dataset_summary(validation))
    replay_counts = parent_replay_counts(train, parent_manifest)
    print(json.dumps(dict(dataSources=data_sources, parentTrainingReplay=replay_counts)),flush=True)
    topology_data = json.loads(Path(args.topologies).read_text(encoding="utf-8"))
    adjacency = {}
    for t in topology_data:
        a = torch.zeros(POINTS, POINTS)
        for p, neighbors in enumerate(t["neighbors"]):
            a[p, neighbors] = 1/len(neighbors)
        adjacency[(t["kind"], t["size"])] = a
    trainable_parameters = [p for p in model.parameters() if p.requires_grad]
    optimizer = torch.optim.AdamW(trainable_parameters, lr=args.learning_rate, weight_decay=1e-4)
    scheduler = torch.optim.lr_scheduler.CosineAnnealingLR(optimizer,args.epochs,eta_min=args.minimum_learning_rate) if args.cosine else None
    ema = copy.deepcopy(model).eval().requires_grad_(False) if args.ema_decay else None
    prepared_train, prepared_validation = Prepared(train,adjacency,device,args.balance_generations), Prepared(validation,adjacency,device,args.balance_generations)
    teacher_value_positions = prepared_train.configure_teacher_value(args.teacher_value_mix)
    if args.auxiliary_soft_policy:
        prepared_train.configure_soft_policy(args.auxiliary_policy_temperature,args.auxiliary_policy_weight)
    if args.policy_anchor:
        teacher = GraphNet().to(device).eval()
        teacher.load_state_dict(torch.load(args.policy_anchor,map_location=device,weights_only=True))
        prepared_train.anchor_policy(teacher,args.batch_size,args.policy_anchor_weight)
        prepared_validation.anchor_policy(teacher,args.batch_size,args.policy_anchor_weight)
        del teacher
    if args.curve_anchor_weight:
        with torch.random.fork_rng(devices=[]):
            teacher = GraphNet()
        teacher = teacher.to(device).eval()
        teacher.load_state_dict(torch.load(args.curve_anchor,map_location=device,weights_only=True))
        prepared_train.cache_curve_anchor(teacher,args.batch_size,args.curve_anchor_weight)
        del teacher
    train_weights = sampling_weights(train,args.selfplay_mass,args.balance_generations) if args.balanced else None
    if args.refresh_policy_surprise:
        refreshed=prepared_train.refresh_surprise(model,args.batch_size)
        print(json.dumps(dict(refreshedTrainingSurprise=dict(count=len(refreshed),mean=sum(refreshed)/len(refreshed),maximum=max(refreshed)))),flush=True)
    if args.policy_surprise_fraction:
        train_weights = surprise_weights(train,train_weights,args.policy_surprise_fraction)
    validation_weights = sampling_weights(validation,args.selfplay_mass,args.balance_generations) if args.balanced else None
    if args.fresh_generation_fraction is not None:
        train_weights = mixed_generation_weights(train,args.fresh_generation_fraction)
        validation_weights = mixed_generation_weights(validation,args.fresh_generation_fraction)
    selection_digest=hashlib.sha256()
    for i,r in sorted(enumerate(validation),key=lambda pair:(pair[1]['record']['kind'],pair[1]['record']['size'],pair[1]['record']['gameId'],pair[1]['record'].get('ply',0))):
        m=r['record'];selection_digest.update(json.dumps([m['kind'],m['size'],m['gameId'],m.get('ply'),m['wdl'],m['score'],m.get('policyEligible',True),validation_weights[i] if validation_weights else None]).encode())
        for key in ('x','global_features','legal','own'):
            selection_digest.update(r[key].numpy().tobytes())
        if m.get('policyEligible',True):
            selection_digest.update(r.get('selection_policy',r['raw_policy']).numpy().tobytes())
    if args.normalize_policy:
        prepared_train.balance_policy(train_weights)
        prepared_validation.balance_policy(validation_weights)
    output_directory = Path(args.output)
    output_directory.mkdir(parents=True,exist_ok=True)
    def save_checkpoint(epoch, current):
        torch.save({k:v.detach().cpu().clone() for k,v in current.state_dict().items()},output_directory/f'epoch-{epoch:02d}.pt')
    if args.checkpoint_every:
        save_checkpoint(0,model)
    initial_metrics = prepared_validation.evaluate(model,args.batch_size,validation_weights)
    initial_by_source = {}
    for source in sorted({r['record']['source'] for r in validation}):
        subset = torch.tensor([r['record']['source']==source for r in validation],device=device)
        initial_by_source[source] = prepared_validation.evaluate(model,args.batch_size,validation_weights,subset)
    print(json.dumps(dict(epoch=0,validation=initial_metrics)),flush=True)
    history = []
    initial_selection = prepared_validation.evaluate(model,args.batch_size,validation_weights,common=True) if args.normal_selection else initial_metrics
    initial_groups = prepared_validation.group_metrics(model,args.batch_size,validation_weights) if args.normal_selection else None
    print(json.dumps(dict(epoch=0,selection=initial_selection)),flush=True)
    best_loss, best_state, best_epoch = initial_selection['loss'], None, 0
    if args.best_validation:
        best_state = {k:v.detach().cpu().clone() for k,v in model.state_dict().items()}
    for epoch in range(args.epochs):
        order = rng.choices(range(len(train)),weights=train_weights,k=args.samples_per_epoch or len(train)) if args.balanced else list(range(len(train)))
        if not args.balanced:
            rng.shuffle(order)
        order = torch.tensor(order,device=device)
        model.train()
        total = 0
        for start in range(0, len(order), args.batch_size):
            indices = order[start:start+args.batch_size]
            optimizer.zero_grad()
            loss = prepared_train.forward(model,indices)[0].mean()
            if not torch.isfinite(loss):
                raise ValueError("Nonfinite training loss")
            loss.backward()
            torch.nn.utils.clip_grad_norm_(trainable_parameters, 5)
            optimizer.step()
            if ema is not None:
                with torch.no_grad():
                    for average, value in zip(ema.parameters(),model.parameters()):
                        average.lerp_(value,1-args.ema_decay)
            total += loss.item()*len(indices)
        model.eval()
        val_metrics = prepared_validation.evaluate(ema if ema is not None else model,args.batch_size,validation_weights)
        selection_metrics = prepared_validation.evaluate(ema if ema is not None else model,args.batch_size,validation_weights,common=True) if args.normal_selection else val_metrics
        val = selection_metrics['loss']
        selectable = not args.checkpoint_every or (epoch+1)%args.checkpoint_every==0
        if args.checkpoint_every and selectable:
            save_checkpoint(epoch+1,ema if ema is not None else model)
        metrics = dict(epoch=epoch+1,sampledPositions=len(order),optimizerSteps=(len(order)+args.batch_size-1)//args.batch_size,trainLoss=total/len(order),validationLoss=val_metrics['loss'],selectionLoss=val,learningRate=optimizer.param_groups[0]['lr'],validation=val_metrics,selection=selection_metrics)
        history.append(metrics)
        if selectable and val < best_loss:
            best_loss, best_epoch = val, epoch+1
            if args.best_validation:
                best_state = {k:v.detach().cpu().clone() for k,v in (ema if ema is not None else model).state_dict().items()}
        print(json.dumps(metrics), flush=True)
        if scheduler is not None:
            scheduler.step()
    if best_state is not None:
        model.load_state_dict(best_state)
    elif ema is not None:
        model.load_state_dict(ema.state_dict())
    validation_metrics = prepared_validation.evaluate(model,args.batch_size,validation_weights)
    selected_metrics = prepared_validation.evaluate(model,args.batch_size,validation_weights,common=True) if args.normal_selection else validation_metrics
    selected_groups = prepared_validation.group_metrics(model,args.batch_size,validation_weights) if args.normal_selection else None
    by_source = {}
    for source in sorted({r['record']['source'] for r in validation}):
        subset = torch.tensor([r['record']['source']==source for r in validation],device=device)
        by_source[source] = prepared_validation.evaluate(model,args.batch_size,validation_weights,subset)
    model.cpu()
    model.eval()
    print(json.dumps(dict(validationMetrics=validation_metrics)),flush=True)
    # Golden batch must have a common topology, as in production searches.
    examples = [r for r in validation if (r["record"]["kind"],r["record"]["size"]) ==
                (validation[0]["record"]["kind"],validation[0]["record"]["size"])]
    auxiliary_metadata = None
    inference_model = model
    if args.auxiliary_soft_policy:
        selected_training_path = Path(args.output)/'selected-training-weights.pt'
        torch.save(model.state_dict(),selected_training_path)
        auxiliary_metadata = dict(temperature=args.auxiliary_policy_temperature,weight=args.auxiliary_policy_weight,
            initializedFrom='resumed policy/passing',trainingParameters=sum(p.numel() for p in model.parameters()),
            selectedTrainingSha256=hashlib.sha256(selected_training_path.read_bytes()).hexdigest(),exported=False)
        inference_model = model.inference_model()
    metadata = export(inference_model, Path(args.output), examples, adjacency,
        dict(seed=args.seed, epochs=args.epochs, trainPositions=len(train), validationPositions=len(validation),
            trainGames=sorted({r["record"]["gameId"] for r in train}),
            validationGames=sorted({r["record"]["gameId"] for r in validation}), history=history,
            device=device, torchVersion=torch.__version__, learningRate=args.learning_rate,
            selectedEpoch=best_epoch if args.best_validation else args.epochs,
            selection=("minimum normal-position common-target validation loss, excluding anchor, at saved epochs including zero" if args.normal_selection else "minimum balanced validation loss including initial checkpoint" if args.balanced else "minimum validation loss including initial checkpoint") if args.best_validation else "last epoch",
            validationMetrics=validation_metrics,initialValidationMetrics=initial_metrics,validationBySource=by_source,initialValidationBySource=initial_by_source,
            sampling=('board/generation/game/thirds' if args.fresh_generation_fraction is not None else 'source/generation/board/game/thirds' if args.balance_generations else 'source/board/game/thirds') if args.balanced else 'uniform positions',selfplayMass=args.selfplay_mass,
            samplesPerEpoch=args.samples_per_epoch or len(train),freshGenerationFraction=args.fresh_generation_fraction,
            emaDecay=args.ema_decay,learningRateSchedule='cosine' if args.cosine else 'constant',minimumLearningRate=args.minimum_learning_rate,
            splitManifestSha256=hashlib.sha256(Path(args.split_manifest).read_bytes()).hexdigest() if args.split_manifest else None,
            dataSources=data_sources, parentTrainingReplay=replay_counts,
            policyTemperature=args.policy_temperature,minimumPolicyConfidence=args.minimum_policy_confidence,
            policyAnchorSha256=hashlib.sha256(Path(args.policy_anchor).read_bytes()).hexdigest() if args.policy_anchor else None,policyAnchorWeight=args.policy_anchor_weight,
            curveAnchorSha256=hashlib.sha256(Path(args.curve_anchor).read_bytes()).hexdigest() if args.curve_anchor else None,curveAnchorWeight=args.curve_anchor_weight,
            auxiliarySoftPolicy=auxiliary_metadata,
            teacherValueMix=args.teacher_value_mix,teacherValuePositions=teacher_value_positions,
            trainable=args.trainable,trainableParameters=sum(p.numel() for p in trainable_parameters),
            normalTraining=args.normal_training,normalSelection=args.normal_selection,normalizePolicy=args.normalize_policy,checkpointEvery=args.checkpoint_every,
            balanceGenerations=args.balance_generations,policySurpriseFraction=args.policy_surprise_fraction,refreshPolicySurprise=args.refresh_policy_surprise,
            requireValidationPolicy=args.require_validation_policy,
            selectionMetrics=selected_metrics,
            initialSelectionMetrics=initial_selection,
            selectionCorpusSha256=selection_digest.hexdigest(),
            initialValidationGroups=initial_groups,validationGroups=selected_groups,
            dataSha256={str(p):hashlib.sha256(Path(p).read_bytes()).hexdigest() for p in args.data}))
    print(json.dumps(dict(parameters=metadata["parameters"], onnxBytes=(Path(args.output)/"model.onnx").stat().st_size)))


if __name__ == "__main__":
    main()
