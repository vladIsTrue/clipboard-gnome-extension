import Clutter from 'gi://Clutter';
import GIRepository from 'gi://GIRepository';
import GLib from 'gi://GLib';
import Meta from 'gi://Meta';
import Shell from 'gi://Shell';
import St from 'gi://St';

import {Extension} from 'resource:///org/gnome/shell/extensions/extension.js';
import * as Main from 'resource:///org/gnome/shell/ui/main.js';
import * as PanelMenu from 'resource:///org/gnome/shell/ui/panelMenu.js';

import {CLIPBOARD, History} from './history.js';
import {Panel} from './panel.js';
import {Thumbnails} from './preview.js';

const SHORTCUT = 'toggle-history';
const TERMINALS = new Set([
    'org.gnome.terminal', 'gnome-terminal', 'gnome-terminal-server', 'org.gnome.console',
    'org.gnome.ptyxis', 'com.raggesilver.blackbox', 'com.gexperts.tilix', 'tilix',
    'terminator', 'xfce4-terminal', 'org.kde.konsole', 'konsole', 'alacritty',
    'kitty', 'net.kovidgoyal.kitty', 'foot', 'org.codeberg.dnkl.foot',
    'org.wezfurlong.wezterm', 'com.mitchellh.ghostty', 'ghostty',
]);

export default class ClipboardRibbon extends Extension {
    enable() {
        const native = GLib.build_filenamev([this.path, 'native']);
        GIRepository.Repository.prepend_search_path(native);
        GIRepository.Repository.prepend_library_path(native);
        imports.gi.versions.ClipboardRibbon = '1.0';
        this._native = imports.gi.ClipboardRibbon;

        this._selection = global.display.get_selection();
        this._history = new History(this._selection,
            () => this._panel?.update(), message => Main.notify(this.metadata.name, message));
        this._thumbnails = new Thumbnails();
        this._panel = new Panel(this._history, this._thumbnails,
            (entry, window) => this._paste(entry, window),
            entry => this._remove(entry));

        this._indicator = new PanelMenu.Button(0, this.metadata.name, true);
        this._indicator.add_child(new St.Icon({
            icon_name: 'edit-paste-symbolic', style_class: 'system-status-icon',
        }));
        this._indicator.connect('button-press-event', () => {
            this._panel.toggle();
            return Clutter.EVENT_STOP;
        });
        this._indicator.connect('key-press-event', (_actor, event) => {
            const key = event.get_key_symbol();
            if (key !== Clutter.KEY_Return && key !== Clutter.KEY_space)
                return Clutter.EVENT_PROPAGATE;
            this._panel.toggle();
            return Clutter.EVENT_STOP;
        });
        Main.panel.addToStatusArea(this.uuid, this._indicator);

        Main.wm.addKeybinding(SHORTCUT, this.getSettings(), Meta.KeyBindingFlags.IGNORE_AUTOREPEAT,
            Shell.ActionMode.NORMAL | Shell.ActionMode.OVERVIEW | Shell.ActionMode.POPUP,
            () => this._panel.toggle());
        this._selectionId = this._selection.connect('owner-changed', (_selection, type, owner) => {
            if (type !== CLIPBOARD)
                return;
            if (owner === this._source)
                return;
            this._cancelPaste();
            if (owner)
                this._history.capture(owner);
        });
        if (!this._history.entries.length)
            this._history.capture(null);
    }

    _paste(entry, target) {
        this._cancelPaste();
        try {
            const files = Object.fromEntries(entry.formats.map(({type, name}) =>
                [type, entry.directory.get_child(name).get_path()]));
            this._source = this._native.create_source(new GLib.Variant('a{ss}', files));
            this._sourceEntry = entry;
            this._selection.set_owner(CLIPBOARD, this._source);
        } catch (error) {
            logError(error, 'Clipboard: restoring entry');
            Main.notify(this.metadata.name, 'Could not restore the clipboard item');
            return;
        }

        this._panel.close();
        if (!target)
            return;

        // Let Mutter deliver keyboard focus and the clipboard offer before sending the shortcut.
        this._pasteTimeout = GLib.timeout_add(GLib.PRIORITY_DEFAULT, 55, () => {
            this._pasteTimeout = 0;
            if (global.display.focus_window === target && Main.actionMode === Shell.ActionMode.NORMAL)
                this._pressPaste(target);
            return GLib.SOURCE_REMOVE;
        });
    }

    _pressPaste(target) {
        const appId = Shell.WindowTracker.get_default().get_window_app(target)?.get_id();
        const terminalsUseShift = [appId, target.get_gtk_application_id(), target.get_wm_class()]
            .some(id => id && TERMINALS.has(id.toLowerCase().replace(/\.desktop$/, '')));
        const shift = terminalsUseShift ? [Clutter.KEY_Shift_L] : [];
        const keys = [Clutter.KEY_Control_L, ...shift, Clutter.KEY_v];
        this._keyboard ??= Clutter.get_default_backend().get_default_seat()
            .create_virtual_device(Clutter.InputDeviceType.KEYBOARD_DEVICE);
        for (const key of keys)
            this._keyboard.notify_keyval(GLib.get_monotonic_time(), key, Clutter.KeyState.PRESSED);
        for (const key of keys.reverse())
            this._keyboard.notify_keyval(GLib.get_monotonic_time(), key, Clutter.KeyState.RELEASED);
    }

    _cancelPaste() {
        if (this._pasteTimeout) {
            GLib.source_remove(this._pasteTimeout);
            this._pasteTimeout = 0;
        }
    }

    _remove(entry) {
        if (entry === this._sourceEntry) {
            this._selection.unset_owner(CLIPBOARD, this._source);
            this._source = null;
            this._sourceEntry = null;
        }
        this._history.remove(entry);
    }

    disable() {
        this._cancelPaste();
        this._keyboard = null;
        Main.wm.removeKeybinding(SHORTCUT);
        if (this._selectionId) {
            this._selection.disconnect(this._selectionId);
            this._selectionId = 0;
        }
        this._history?.destroy();
        this._thumbnails?.destroy();
        this._panel?.destroy();
        this._indicator?.destroy();
        this._panel = null;
        this._indicator = null;
        this._history = null;
        this._thumbnails = null;
        this._selection = null;
        this._source = null;
        this._sourceEntry = null;
        this._native = null;
    }
}
