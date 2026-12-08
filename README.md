# Cinder

A Windows desktop app for chatting with a local model: the app of [Strata](https://github.com/Niko1221/Strata) running the [Basalt](https://github.com/jesdga95/basalt) engine on an NVIDIA graphics card.

Opening Cinder starts Basalt. The model loads at the first message, and closing Cinder stops the engine and frees the graphics card.

Cinder is a personal project. It is not made or endorsed by the Strata or Basalt projects.

## State

Early. Chat, pictures and the context size setting work. Downloading and switching models is not there yet, the Monitor page does not read Basalt, and some texts still say Strata.

## Build

1. Install a Basalt release in a folder that holds `basalt_config.json` and `basalt-<version>` (with its `.venv`), and install Strata v0.2.28, whose Node and agent Harness are reused.
2. In `app/host`: `npm ci`, then `npm run build`.
3. In `app/desktop/src-tauri`: create an empty `resources/harness` folder, set `CARGO_TARGET_DIR` to `<repo>/target`, then run `cargo build --release --features tauri/custom-protocol`.
4. `./assemble.ps1 -Basalt <Basalt folder> -Strata <installed Strata app folder>`
5. Open `<Basalt folder>\app\Cinder.exe`.

## Source and licence

The first commit is the app part of Strata v0.2.28 (commit e654c31512), unchanged. Strata is MIT licensed, copyright Niko1221 and the Strata contributors: see [LICENSE](LICENSE) and `notices`. Basalt (MIT) is used as released and is not included here.
