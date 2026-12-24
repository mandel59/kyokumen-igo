// Kyokugo AI v2: selective alpha-beta search on the graph board. No learned model.
use crate::board::{Game, Scratch, Topology};
use crate::rng::Rng;
use crate::endgame;

/// The search depth, widths (12/6), stone scale (1), capture ordering (12),
/// terminal win reward and root noise remain fixed while tuning these 13 weights.
pub const N: usize = 13;
pub const BOUNDS: [(&str, f64, f64); N] = [
    ("influence", 0.1, 3.0), ("influenceSoftness", 1.0, 16.0),
    ("atariPerStone", 0.2, 4.0), ("atariBias", 0.0, 8.0),
    ("twoLibertyPerStone", 0.0, 1.2),
    ("savePerStone", 0.0, 6.0), ("saveCap", 2.0, 40.0),
    ("killPerStone", 0.0, 8.0), ("killCap", 2.0, 48.0),
    ("liberty", 0.0, 3.0), ("enemyAdjacent", -2.0, 3.0),
    ("friendAdjacent", -2.0, 2.0), ("selfAtariPenalty", 0.0, 40.0),
];
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
enum Style { Classic, Tactical, SmallTactical }

#[derive(Clone, Copy, Debug, PartialEq)]
pub struct Params { pub values: [f64; N], style: Style }
impl Params {
    /// The original hand-set search parameters, preserved for reproducible comparisons.
    pub fn legacy() -> Self { Self { style: Style::Classic, values: [1.0,6.0,1.7,2.0,0.2,2.0,20.0,3.0,24.0,0.8,0.3,-0.1,16.0] } }
    /// Robust CEM self-play tuning, seed 20261040; see experiments/ai/v2/2026-10-21-tuning/README.md.
    pub fn tuned() -> Self { Self { style: Style::Classic, values: [1.0, 6.988, 1.307, 2.382, 0.413, 2.0, 20.0, 3.0, 24.0, 0.8, 0.3, -0.1, 16.0] } }
    /// Board-wise acceptance on independent games; see experiments/ai/v2/2026-10-21-tuning/README.md.
    pub fn for_points(points: usize) -> Self {
        if matches!(points, 49 | 81) { Self::tuned() } else { Self::legacy() }
    }
    /// Only the six curved boards qualified at depth four. Among the supported
    /// graphs, only planar grids have degree-two corners. Point count alone
    /// cannot distinguish a torus from a plane of the same size.
    fn for_search(t: &Topology, depth: u32) -> Self {
        let mut params = Self::for_points(t.len());
        if depth == 4 && t.neighbors.iter().all(|ns| ns.len() >= 3) {
            params.style = if t.len() <= 56 { Style::SmallTactical } else { Style::Tactical };
        }
        params
    }
    pub fn from_vector(values: [f64; N]) -> Self {
        Self { style: Style::Classic, values: std::array::from_fn(|i| {
            assert!(values[i].is_finite(), "non-finite search parameter");
            (values[i].clamp(BOUNDS[i].1, BOUNDS[i].2)*1000.0).round()/1000.0
        }) }
    }
}

#[derive(Default, Clone, Copy)]
pub struct Stats { pub nodes: usize }
#[derive(Clone, Copy)]
struct Candidate { point: Option<usize>, priority: f64 }

fn black_value(game: &Game, scratch: &mut Scratch, params: &Params) -> f64 {
    let [influence_weight, softness, atari_per_stone, atari_bias, two_liberty_per_stone, ..]=params.values;
    if game.ended {
        let (b,w)=game.score();let margin=b-w;
        return if margin>0.0 {10000.0+margin} else if margin<0.0 {-10000.0+margin} else {0.0};
    }
    let t=game.topology;let n=t.len();
    let mut influence=vec![0i32;n];let mut value=-game.komi;
    for (i,&stone) in game.board.iter().enumerate() {
        if stone==0 {continue;}
        let color=if stone==1 {1}else{-1};
        value+=color as f64;
        for &(q,f) in &t.ball[i] {influence[q]+=color*f;}
    }
    for i in 0..n {
        if game.board[i]==0 {
            let f=influence[i] as f64;
            // On small curved boards, discount weak, scattered influence.
            value += if params.style == Style::SmallTactical {
                influence_weight * (f * f.abs() / (f * f + softness * softness))
            } else {
                influence_weight * f / (f.abs() + softness)
            };
        }
    }
    let mut seen=vec![false;n];
    for i in 0..n {
        let stone=game.board[i];
        if stone==0||seen[i] {continue;}
        let liberties=scratch.group(&game.board,&t.neighbors,i);
        let size=scratch.stones.len() as f64;
        for &p in &scratch.stones {seen[p]=true;}
        let color=if stone==1 {1.0}else{-1.0};
        // At the depth limit, a chain in atari with the next move can still
        // extend or capture. Also account for pressure one move before atari.
        let danger = match (params.style, liberties) {
            (Style::Classic, 0 | 1) => atari_per_stone * size + atari_bias,
            (Style::Classic, 2) => two_liberty_per_stone * size,
            (Style::Classic, _) => 0.0,
            (_, 0 | 1) if stone == game.turn => 0.45 * atari_per_stone * size + 0.25 * atari_bias,
            (_, 0 | 1) => atari_per_stone * size + 0.5 * atari_bias,
            (_, 2) => two_liberty_per_stone * size + 0.5,
            (_, 3) => 0.1 * size,
            _ => 0.0,
        };
        value-=color*danger;
    }
    value
}
#[derive(Clone, Copy, Default)]
struct Contact {
    friends: u8,
    enemies: u8,
    urgency: f64,
}

// Count each chain once at each of its liberties. A bend in a single chain
// is neither a cut nor a connection, even when it touches a point twice.
fn contacts(game: &Game, scratch: &mut Scratch, params: &Params) -> Vec<Contact> {
    let [_, _, _, _, _, save_per_stone, save_cap, kill_per_stone, kill_cap, ..] = params.values;
    let t = game.topology;
    let n = t.len();
    let mut result = vec![Contact::default(); n];
    let mut seen = vec![false; n];
    let mut last_chain = vec![n; n];
    for i in 0..n {
        if game.board[i] == 0 || seen[i] { continue; }
        let liberties = scratch.group(&game.board, &t.neighbors, i);
        let size = scratch.stones.len() as f64;
        let friend = game.board[i] == game.turn;
        let urgency = match (liberties, friend) {
            (1, true) => (size * save_per_stone).min(save_cap)
                + if params.style == Style::Classic { 0.0 } else { 3.0 },
            (1, false) => (size * kill_per_stone).min(kill_cap),
            (2, true) if params.style != Style::Classic => 1.0 + 0.5 * size.min(6.0),
            (2, false) if params.style != Style::Classic => 2.0 + 0.6 * size.min(6.0),
            _ => 0.0,
        };
        for &p in &scratch.stones {
            seen[p] = true;
            if params.style == Style::Classic && liberties != 1 { continue; }
            for &q in &t.neighbors[p] {
                if game.board[q] != 0 || last_chain[q] == i { continue; }
                last_chain[q] = i;
                let c = &mut result[q];
                if friend { c.friends += 1; } else { c.enemies += 1; }
                c.urgency += urgency;
            }
        }
    }
    result
}

fn candidates(game:&Game,scratch:&mut Scratch,width:usize,random:Option<&mut Rng>,params:&Params)->Vec<Candidate> {
    let [_,_,_,_,_,_,_,_,_,liberty,enemy_adjacent,friend_adjacent,self_atari_penalty]=params.values;
    let t=game.topology;
    let mut random=random;
    let mut choices=Vec::new();
    let small = params.style == Style::SmallTactical;
    for (i,c) in contacts(game,scratch,params).iter().enumerate() {
        if game.board[i]!=0 {continue;}
        let neighbors=&t.neighbors[i];
        let friends=neighbors.iter().filter(|&&p|game.board[p]==game.turn).count();
        let enemies=neighbors.iter().filter(|&&p|game.board[p]==3-game.turn).count();
        if friends == neighbors.len() {
            // An empty point surrounded by distinct chains can connect them.
            let skip = if params.style == Style::Classic { c.urgency == 0.0 } else { c.friends == 1 };
            if skip { continue; }
        }
        let Some(m)=game.analyze(i,scratch)else{continue};
        let mut value = m.captured as f64 * 12.0 + c.urgency
            + m.liberties.min(if small { 4 } else { 6 }) as f64 * liberty;
        if small && c.friends > 1 { value += 1.4; }
        if small && c.enemies > 1 { value += 1.6; }
        value+=enemies as f64*enemy_adjacent+friends as f64*friend_adjacent;
        if m.liberties==1&&m.captured==0 {value-=self_atari_penalty;}
        if let Some(rng)=random.as_deref_mut(){value+=rng.f64()*0.05;}
        choices.push(Candidate{point:Some(i),priority:value});
    }
    choices.sort_by(|a,b|b.priority.total_cmp(&a.priority));
    choices.truncate(width);
    // Passing is a real move, including accepting a winning two-pass result.
    choices.push(Candidate{point:None,priority:f64::NEG_INFINITY});
    choices
}
fn negamax(game:&Game,scratch:&mut Scratch,depth:u32,mut alpha:f64,beta:f64,stats:&mut Stats,params:&Params)->f64 {
    stats.nodes+=1;
    if depth==0||game.ended {
        return black_value(game,scratch,params)*if game.turn==1 {1.0}else{-1.0};
    }
    let mut best=f64::NEG_INFINITY;
    for candidate in candidates(game,scratch,6,None,params) {
        let mut child=game.clone();
        assert!(match candidate.point {Some(p)=>child.play(p,scratch),None=>child.pass()});
        let value=-negamax(&child,scratch,depth-1,-beta,-alpha,stats,params);
        best=best.max(value);alpha=alpha.max(value);
        if alpha>=beta {break;}
    }
    best
}

pub fn choose_search(game:&Game,depth:u32,seed:u32)->(Option<usize>,Stats) {
    choose_with_params(game,depth,seed,&Params::for_search(game.topology,depth.clamp(1,4)))
}

pub fn choose_with_params(game:&Game,depth:u32,seed:u32,params:&Params)->(Option<usize>,Stats) {
    let mut stats=Stats::default();
    if game.ended {return (None,stats);}
    if endgame::wins_by_passing(game) {return (None,stats);}
    // A certified lost root also skips alpha-beta; inner evaluations stay unchanged.
    if endgame::proven_loss_margin(game)>0. {return (None,stats);}
    let mut scratch=Scratch::new(game.topology.len());
    let mut random=Rng::new(seed as u64);
    let choices=candidates(game,&mut scratch,12,Some(&mut random),params);
    let mut best=None;let mut best_value=f64::NEG_INFINITY;
    for candidate in choices {
        let mut child=game.clone();
        assert!(match candidate.point {Some(p)=>child.play(p,&mut scratch),None=>child.pass()});
        let value=-negamax(&child,&mut scratch,depth.clamp(1,4)-1,f64::NEG_INFINITY,-best_value,&mut stats,params);
        if value>best_value+1e-9 {best_value=value;best=candidate.point;}
    }
    (best,stats)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::board::{Kind,Topology};
    fn position<'a>(topology:&'a Topology,komi:f64,moves:&[i32])->Game<'a> {
        let mut game=Game::new(topology,komi);
        let mut scratch=Scratch::new(topology.len());
        for &m in moves {
            assert!(if m<0 {game.pass()} else {game.play(m as usize,&mut scratch)});
        }
        game
    }
    #[test]
    fn only_curved_boards_at_full_depth_use_the_new_style() {
        for (kind, sizes) in [(Kind::Sphere, [3,4,5]), (Kind::Torus, [7,9,11]), (Kind::Plane, [7,9,11])] {
            for (index, size) in sizes.into_iter().enumerate() {
                let t = Topology::new(kind, size);
                for depth in 1..=4 {
                    let params = Params::for_search(&t, depth);
                    assert_eq!(params.values, Params::for_points(t.len()).values);
                    let expected = match (kind, depth, index) {
                        (Kind::Plane, _, _) | (_, 1..=3, _) => Style::Classic,
                        (_, _, 0) => Style::SmallTactical,
                        _ => Style::Tactical,
                    };
                    assert_eq!(params.style, expected);
                }
            }
        }
    }
    #[test]
    fn distinguishes_a_bend_from_two_chains_and_counts_each_threat_once() {
        let t = Topology::new(Kind::Torus, 7);
        let params = Params::for_search(&t, 4);
        let mut scratch = Scratch::new(t.len());
        // White 17-16-23 touches 24 twice. Its only liberties are 24 and 30.
        let game = position(&t, 6.5, &[9,16,15,17,10,23,18,0,22,1]);
        let c = contacts(&game, &mut scratch, &params);
        assert_eq!(c[24].enemies, 1);
        assert_eq!(c[24].urgency, c[30].urgency);
        assert!(c[24].urgency > 0.0);
        // Without 16 the two chains share two liberties. Playing at 24
        // threatens both even though no stones are captured immediately.
        let split = position(&t, 6.5, &[10,17,18,23,22,0,30,1]);
        let c = contacts(&split, &mut scratch, &params);
        assert_eq!(c[24].enemies, 2);
        assert!(c[24].urgency > 5.0);
        assert!(candidates(&split, &mut scratch, 6, None, &params)
            .iter().any(|m| m.point == Some(24)));
    }
    #[test]
    fn the_side_to_move_can_respond_to_atari_at_the_horizon() {
        let t = Topology::new(Kind::Torus, 7);
        let mut scratch = Scratch::new(t.len());
        let params = Params::for_search(&t, 4);
        let mut game = position(&t, 6.5, &[17,24,31,0,23]);
        let can_escape = black_value(&game, &mut scratch, &params);
        assert!(game.pass());
        assert!(black_value(&game, &mut scratch, &params) > can_escape);
    }
    #[test]
    fn draws_are_zero_and_terminal_wins_have_the_correct_sign() {
        let t=Topology::new(Kind::Torus,7);
        let mut scratch=Scratch::new(t.len());
        assert_eq!(black_value(&position(&t,0.0,&[-1,-1]),&mut scratch,&Params::tuned()),0.0);
        assert!(black_value(&position(&t,6.5,&[-1,-1]),&mut scratch,&Params::tuned())< -10000.0);
        assert!(black_value(&position(&t,-6.5,&[-1,-1]),&mut scratch,&Params::tuned())>10000.0);
    }
    #[test]
    fn accepts_a_winning_pass_and_rejects_a_losing_pass() {
        let t=Topology::new(Kind::Torus,7);
        assert_eq!(choose_search(&position(&t,6.5,&[-1]),4,1).0,None);
        assert!(choose_search(&position(&t,-6.5,&[-1]),4,1).0.is_some());
    }
    #[test]
    fn immediate_winning_pass_takes_priority_on_all_boards_and_for_both_colours() {
        for (kind,size) in [(Kind::Sphere,3),(Kind::Sphere,4),(Kind::Sphere,5),(Kind::Torus,7),(Kind::Torus,9),(Kind::Torus,11)] {
            let t=Topology::new(kind,size);
            for colour in [1,2] {for preceding_pass in [true,false] {for margin in [0.5,0.,-0.5] {
                let mut moves=if colour==1 {vec![0,2,5]}else{vec![0,2]};
                moves.push(if preceding_pass {-1}else{8});
                let mut game=position(&t,0.,&moves);let (black,white)=game.score();
                game.komi=black-white+if colour==1 {-margin}else{margin};
                assert_eq!(game.turn,colour);
                for depth in 1..=4 {
                    let (chosen,stats)=choose_search(&game,depth,3);
                    if preceding_pass&&margin>0. {
                        assert_eq!(chosen,None);assert_eq!(stats.nodes,0);
                        let mut ended=game.clone();assert!(ended.pass());assert!(ended.ended);
                        let (black,white)=ended.score();assert_eq!(black>white,colour==1);
                    } else {assert!(stats.nodes>0,"non-winning or first passes must still search");}
                }
            }}}
        }
    }
    #[test]
    fn captures_atari_and_preserves_the_root_position() {
        let t=Topology::new(Kind::Torus,7);
        let game=position(&t,6.5,&[17,24,18,25,19,26,31,0,32,1,33,2,23,3]);
        let before=game.clone();
        let (point,stats)=choose_search(&game,4,19);
        let mut scratch=Scratch::new(t.len());
        assert!(game.analyze(point.unwrap(),&mut scratch).unwrap().captured>=3);
        assert_eq!(game.board,before.board);
        assert_eq!(game.turn,before.turn);
        assert_eq!(game.history,before.history);
        assert_eq!(game.score(),before.score());
        assert!(stats.nodes>1&&stats.nodes<=5000);
    }
    #[test]
    fn respects_superko_and_is_reproducible() {
        let t=Topology::new(Kind::Torus,7);
        let game=position(&t,0.5,&[17,24,31,18,23,32,0,26,25]);
        let mut scratch=Scratch::new(t.len());
        assert!(game.analyze(24,&mut scratch).is_none());
        let point=choose_search(&game,4,23).0;
        assert_ne!(point,Some(24));
        assert_eq!(point,choose_search(&game,4,23).0);
        if let Some(point)=point {assert!(game.analyze(point,&mut scratch).is_some());}
    }
    #[test]
    fn parameters_are_bounded_rounded_and_reject_nonfinite_values() {
        let below=Params::from_vector([-100.0;N]);
        let above=Params::from_vector([100.0;N]);
        for k in 0..N {
            assert_eq!(below.values[k],BOUNDS[k].1);
            assert_eq!(above.values[k],BOUNDS[k].2);
        }
        let mut v=Params::legacy().values;
        v[0]=1.23456;
        assert_eq!(Params::from_vector(v).values[0],1.235);
        v[0]=f64::NAN;
        assert!(std::panic::catch_unwind(||Params::from_vector(v)).is_err());
    }
    #[test]
    fn never_moves_after_the_game_ends() {
        let t=Topology::new(Kind::Sphere,3);
        assert_eq!(choose_search(&position(&t,0.0,&[-1,-1]),4,1).0,None);
    }
    #[test]
    fn certified_loss_passes_before_search_on_every_board_and_for_both_colours() {
        for (kind,size) in [(Kind::Sphere,3),(Kind::Sphere,4),(Kind::Sphere,5),(Kind::Torus,7),(Kind::Torus,9),(Kind::Torus,11)] {
            let t=Topology::new(kind,size);let n=t.len();
            let other=(1..n).find(|p|!t.neighbors[0].contains(p)).unwrap();
            let stones:Vec<_>=(0..n).filter(|&p|p!=0&&p!=other).collect();
            for loser in [1,2] {
                let mut moves=vec![];
                for &p in &stones {
                    if loser==1 {moves.extend([-1,p as i32]);}
                    else {if !moves.is_empty(){moves.push(-1);}moves.push(p as i32);}
                }
                let game=position(&t,6.5,&moves);assert_eq!(game.turn,loser);
                let before=game.clone();
                for depth in 1..=4 {
                    let (point,stats)=choose_search(&game,depth,19);
                    assert_eq!(point,None);assert_eq!(stats.nodes,0);
                }
                assert_eq!(game.board,before.board);assert_eq!(game.history,before.history);
                assert_eq!(game.turn,before.turn);assert_eq!(game.score(),before.score());
                // A possible draw or win must still enter normal search.
                for advantage in [0.,0.5] {
                    let komi=if loser==1 {4.-n as f64-advantage}else{n as f64-4.+advantage};
                    let tied=position(&t,komi,&moves);
                    assert_eq!(endgame::proven_loss_margin(&tied),0.);
                    assert!(choose_search(&tied,1,19).1.nodes>0);
                }
            }
        }
    }
    #[test]
    fn unsettled_enclosures_and_small_living_groups_still_enter_search() {
        let t=Topology::new(Kind::Torus,7);
        let one_eye:Vec<_>=(0..49).filter(|p|![16,17,18,23,24,25].contains(p)).flat_map(|p|[-1,p]).collect();
        let sparse:Vec<_>=[8,9,10,11,12,15,17,19,22,23,24,25,26].iter().flat_map(|&p|[-1,p]).collect();
        for moves in [one_eye,sparse] {
            let game=position(&t,6.5,&moves);
            assert_eq!(endgame::proven_loss_margin(&game),0.);
            assert!(choose_search(&game,4,19).1.nodes>0);
        }
    }
}
