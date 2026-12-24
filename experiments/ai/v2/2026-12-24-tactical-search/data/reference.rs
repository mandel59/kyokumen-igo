// Produce native decisions on the original archived positions without
// changing the sequence of moves used to reach the following positions.
#[path="../../../../../tools/ai-tuner/src/board.rs"] mod board;
#[path="../../../../../tools/ai-tuner/src/rng.rs"] mod rng;
#[path="../../../../../tools/ai-tuner/src/search.rs"] mod search;
#[path="../../../../../tools/ai-tuner/src/endgame.rs"] mod endgame;
use board::{Game, Kind, Scratch, Topology};
use std::io::{self, BufRead};

fn main() {
    for line in io::stdin().lock().lines() {
        let line = line.unwrap();
        let mut parts = line.split_whitespace();
        let kind = match parts.next().unwrap() {
            "sphere" => Kind::Sphere, "torus" => Kind::Torus, _ => panic!(),
        };
        let t = Topology::new(kind, parts.next().unwrap().parse().unwrap());
        let mut g = Game::new(&t, parts.next().unwrap().parse().unwrap());
        let mut scratch = Scratch::new(t.len());
        let mut answers = vec![];
        while let Some(seed) = parts.next() {
            let played: i32 = parts.next().unwrap().parse().unwrap();
            if seed != "-" {
                let seed = seed.parse().unwrap();
                let classic = search::Params::for_points(t.len());
                let old = search::choose_with_params(&g, 4, seed, &classic).0;
                let current = search::choose_search(&g, 4, seed).0;
                answers.push([old, current].map(|m| m.map_or(-1, |p| p as i32)));
            }
            assert!(if played == -1 {g.pass()} else {g.play(played as usize, &mut scratch)});
        }
        println!("{answers:?}");
    }
}
