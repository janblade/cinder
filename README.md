# Cinder

A Windows desktop app for chatting with a local model: the app of [Strata](https://github.com/Niko1221/Strata) running the [Basalt](https://github.com/jesdga95/basalt) engine on an NVIDIA graphics card.

Opening Cinder starts Basalt. The model loads at the first message, and closing Cinder stops the engine and frees the graphics card.

Cinder is a personal project. It is not made or endorsed by the Strata or Basalt projects.

## State

Works: chat with the agent's file and terminal tools, pictures, the context size, downloading, switching and deleting models, the Monitor page and Basalt's own console inside the app, a phone app for Android that shares its chats with the PC (`app/android`), a "keep a chat under" size limit so long chats stay quick, and the Starfield look. Some texts still say Strata.

Current base: Strata v0.2.37, checked with Basalt 0.10.0.

## Install

Take `Cinder-<version>-windows-x64.zip` from the releases page and follow the `INSTALL.txt` inside. The zip holds the app only: the engine and a model come from Basalt.

## Build

1. Install a Basalt release in a folder that holds `basalt_config.json` and `basalt-<version>` (with its `.venv`), and install Strata, whose Node and agent Harness are reused.
2. In `app/host`: `npm ci`, then `npm run build`.
3. In `app/desktop/src-tauri`: create an empty `resources/harness` folder, set `CARGO_TARGET_DIR` to `<repo>/target`, then run `cargo build --release --features tauri/custom-protocol`.
4. `./assemble.ps1 -Basalt <Basalt folder> -Strata <installed Strata app folder>`
5. Open `<Basalt folder>\app\Cinder.exe`.

## Update

`cinder\update.ps1` brings both halves up to date: it installs the latest Basalt beside the old one, moves the source to the newest Strata tag with Cinder's changes on top, builds, tests and installs. See [cinder/UPDATE.md](cinder/UPDATE.md).

## Source and licence

The first commit is the app part of Strata v0.2.28 (commit e654c31512), unchanged. Later commits follow Strata's release tags (now v0.2.37) with Cinder's changes on top. Strata is MIT licensed, copyright Niko1221 and the Strata contributors: see [LICENSE](LICENSE) and `notices`. Basalt (MIT) is used as released and is not included here.
