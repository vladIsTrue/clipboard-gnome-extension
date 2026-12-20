# clipboard

A clipboard history extension for GNOME Shell 46. Press **Ctrl+Alt+V**, pick a previous copy, and press **Enter** to paste it into the window you were using.

![Clipboard history on GNOME in dark mode, with an image, a link, and text previews](docs/clipboard-history.png)

## Usage

| Action | Shortcut or control |
| --- | --- |
| Open clipboard history | <kbd>Ctrl</kbd>+<kbd>Alt</kbd>+<kbd>V</kbd> or the clipboard icon in the GNOME top bar |
| Select an item | <kbd>↑</kbd> / <kbd>↓</kbd> or click the item |
| Paste the selected item | <kbd>Enter</kbd> |
| Close the panel | <kbd>Esc</kbd> or click outside the panel |
| Delete an item from history | Click its trash icon |

The translucent panel follows GNOME's light or dark appearance. It shows previews of text, links, files, and images. With FFmpeg installed, it also shows video thumbnails and audio waveforms. The extension sends <kbd>Ctrl</kbd>+<kbd>Shift</kbd>+<kbd>V</kbd> in recognized terminal applications.

## Install from source

The extension targets **GNOME Shell 46** and uses a native module built against **Mutter 14**. Install the build dependencies on Ubuntu 24.04.

```bash
sudo apt install build-essential pkg-config libmutter-14-dev libglib2.0-dev-bin
```

Build and install for your user account from the repository root.

```bash
make install
```

Sign out of GNOME and sign back in to load the extension. Enable **clipboard** in the Extensions app or with the command below.

```bash
gnome-extensions enable clipboard-ribbon@local
```

For video and audio previews, install FFmpeg with `sudo apt install ffmpeg`.

### Build an installable ZIP

With `zip` installed, run the following commands from the repository root.

```bash
make package
gnome-extensions install "build/clipboard-ribbon@local-gnome46-$(uname -m).zip"
```

The archive contains a native module for the build machine's architecture. To replace an existing ZIP installation, add `--force` to the install command, then sign out and back in.

## Clipboard data

The extension keeps the latest **20 items** across sessions. It stores the formats supplied by the source application, including rich text, image data, and application-specific formats. If a file manager copies a file or folder by path, the original needs to remain available for pasting.

History is stored locally in `$XDG_DATA_HOME/clipboard-ribbon` (defaults to `~/.local/share/clipboard-ribbon`). The history directory remains on disk after uninstalling the extension.

## License

[MIT](LICENSE)
