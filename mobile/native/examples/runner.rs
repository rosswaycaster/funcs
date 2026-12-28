use std::io::{self, BufRead};
fn main() {
    let path = std::env::args_os()
        .nth(1)
        .expect("path to bundled funcs directory");
    let engine = funcs_native::Engine::from_dir(path.into());
    for line in io::stdin().lock().lines().map_while(Result::ok) {
        println!("{}", engine.request(line));
    }
}
