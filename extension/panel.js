import Clutter from 'gi://Clutter';
import Pango from 'gi://Pango';
import Shell from 'gi://Shell';
import St from 'gi://St';

import * as Main from 'resource:///org/gnome/shell/ui/main.js';

import {describe} from './preview.js';

function iconButton(iconName, accessibleName, callback) {
    const button = new St.Button({
        accessible_name: accessibleName,
        style_class: 'cr-icon-button',
        can_focus: true,
        child: new St.Icon({icon_name: iconName, icon_size: 17}),
    });
    button.connect('clicked', callback);
    return button;
}

export class Panel {
    constructor(history, thumbnails, onPaste, onRemove) {
        this.history = history;
        this.thumbnails = thumbnails;
        this.onPaste = onPaste;
        this.onRemove = onRemove;
        this.rows = new Map();

        this.overlay = new St.Widget({reactive: true});
        this.backdrop = new St.Widget({reactive: true});
        this.panel = new St.BoxLayout({
            vertical: true, reactive: true, style_class: 'cr-panel',
            accessible_name: 'Clipboard history',
        });
        this.settings = St.Settings.get();
        this.settings.connectObject('notify::color-scheme', () => this._updateTheme(), this.panel);
        this._updateTheme();
        this.overlay.add_child(this.backdrop);
        this.overlay.add_child(this.panel);
        this.backdrop.connect('button-press-event', () => {
            this.close();
            return Clutter.EVENT_STOP;
        });
        this.overlay.connect('key-press-event', (_actor, event) => this._keyPress(event));
        this.overlay.connect('captured-event', (_actor, event) => this._captureEnter(event));

        this.scroll = new St.ScrollView({
            x_expand: true, y_expand: true,
            hscrollbar_policy: St.PolicyType.NEVER, vscrollbar_policy: St.PolicyType.AUTOMATIC,
        });
        this.list = new St.BoxLayout({vertical: true, style_class: 'cr-list'});
        this.scroll.set_child(this.list);
        this.panel.add_child(this.scroll);

        this.empty = new St.Icon({
            icon_name: 'edit-copy-symbolic', icon_size: 32, style_class: 'cr-empty',
            accessible_name: 'Clipboard history is empty', x_align: Clutter.ActorAlign.CENTER,
        });
        this.list.add_child(this.empty);

        Main.layoutManager.addTopChrome(this.overlay);
        this.overlay.hide();
    }

    _updateTheme() {
        if (this.settings.color_scheme === St.SystemColorScheme.PREFER_DARK)
            this.panel.add_style_class_name('cr-dark');
        else
            this.panel.remove_style_class_name('cr-dark');
    }

    toggle() {
        if (this.grab) {
            this.close();
            return;
        }
        const monitor = Main.layoutManager.currentMonitor;
        if (!monitor)
            return;
        const area = Main.layoutManager.getWorkAreaForMonitor(monitor.index);
        const width = Math.min(374, area.width - 30);
        this.pasteTarget = Main.actionMode === Shell.ActionMode.NORMAL
            ? global.display.focus_window : null;
        this.overlay.set_size(global.stage.width, global.stage.height);
        this.backdrop.set_size(global.stage.width, global.stage.height);
        this.panel.set_size(width, area.height - 24);
        this.panel.set_position(area.x + area.width - width - 12, area.y + 12);
        this.overlay.show();
        this.grab = Main.pushModal(this.overlay, {actionMode: Shell.ActionMode.POPUP});
        if (this.grab.get_seat_state() === Clutter.GrabState.NONE) {
            this.close();
            return;
        }
        this.update();
        this.scroll.vadjustment.value = 0;
        this._focus(0);
    }

    close() {
        if (this.grab) {
            Main.popModal(this.grab);
            this.grab = null;
        }
        this.overlay.hide();
        this.pasteTarget = null;
    }

    update() {
        if (!this.grab)
            return;

        const entries = this.history.entries;
        this.empty.visible = entries.length === 0;
        const focus = global.stage.get_key_focus();
        let resetFocus = focus === this.overlay;
        for (const [entry, row] of this.rows) {
            if (!entries.includes(entry)) {
                resetFocus ||= focus && row.container.contains(focus);
                row.container.destroy();
                this.rows.delete(entry);
            }
        }

        entries.forEach((entry, index) => {
            const row = this.rows.get(entry) ?? this._createRow(entry);
            if (row.container.get_parent())
                this.list.set_child_at_index(row.container, index);
            else
                this.list.insert_child_at_index(row.container, index);
        });
        if (resetFocus)
            this._focus(0);
    }

    _createRow(entry) {
        const container = new St.BoxLayout({style_class: 'cr-card'});
        const body = new St.BoxLayout({
            vertical: true, x_expand: true, x_align: Clutter.ActorAlign.FILL,
            style_class: 'cr-card-body',
        });
        const icon = new St.Icon({icon_name: 'edit-copy-symbolic', icon_size: 16, style_class: 'cr-kind-icon'});
        icon.x_align = Clutter.ActorAlign.START;
        body.add_child(icon);
        const detail = new St.Label({style_class: 'cr-detail', visible: false});
        detail.clutter_text.line_wrap = true;
        detail.clutter_text.line_wrap_mode = Pango.WrapMode.WORD_CHAR;
        detail.clutter_text.ellipsize = Pango.EllipsizeMode.END;
        body.add_child(detail);
        const button = new St.Button({
            child: body, can_focus: true, x_expand: true, accessible_name: 'Clipboard item',
            style_class: 'cr-copy-button',
            y_align: Clutter.ActorAlign.FILL,
        });
        button.connect('clicked', () => this._focus(this.history.entries.indexOf(entry)));
        button.connect('key-focus-in', () => {
            const adjustment = this.scroll.vadjustment;
            const y = container.get_allocation_box().y1;
            const bottom = y + container.height;
            if (y < adjustment.value)
                adjustment.value = y;
            else if (bottom > adjustment.value + adjustment.page_size)
                adjustment.value = bottom - adjustment.page_size;
        });
        container.add_child(button);
        const remove = iconButton('user-trash-symbolic', 'Delete clipboard item', () => {
            const index = this.history.entries.indexOf(entry);
            this.onRemove(entry);
            this._focus(Math.max(0, Math.min(index, this.history.entries.length - 1)));
        });
        remove.y_align = Clutter.ActorAlign.START;
        container.add_child(remove);

        const row = {container, button};
        this.rows.set(entry, row);
        this._fillPreview(entry, row, {body, icon, detail});
        return row;
    }

    async _fillPreview(entry, row, {body, icon, detail}) {
        try {
            entry.preview ??= describe(entry);
            const info = await entry.preview;
            if (this.rows.get(entry) !== row)
                return;
            icon.icon_name = info.icon;
            detail.text = info.detail.split('\n').slice(0, 3).join('\n').slice(0, 320);
            detail.visible = detail.text.length !== 0;
            row.button.accessible_name = detail.text || info.kind;
            if (!info.mediaFile)
                return;
            entry.thumbnail ??= this.thumbnails.get(entry, info);
            const file = await entry.thumbnail;
            if (!file || this.rows.get(entry) !== row)
                return;
            const width = Math.max(32, Math.min(this.panel.width - 120, 254));
            const height = info.kind === 'audio' ? 53 : 118;
            const scale = St.ThemeContext.get_for_stage(global.stage).scale_factor;
            const preview = St.TextureCache.get_default().load_file_async(file, width, height, scale, 1);
            preview.x_align = Clutter.ActorAlign.START;
            body.add_child(preview);
        } catch {
            // The payload remains available even when a preview cannot be read.
        }
    }

    _focus(index) {
        const entry = this.history.entries[index];
        const actor = this.rows.get(entry)?.button ?? this.overlay;
        global.stage.set_key_focus(actor);
    }

    _captureEnter(event) {
        if (event.type() !== Clutter.EventType.KEY_PRESS)
            return Clutter.EVENT_PROPAGATE;
        const symbol = event.get_key_symbol();
        if (symbol !== Clutter.KEY_Return && symbol !== Clutter.KEY_KP_Enter)
            return Clutter.EVENT_PROPAGATE;
        const focus = global.stage.get_key_focus();
        const entry = this.history.entries.find(item => this.rows.get(item)?.button === focus);
        if (!entry)
            return Clutter.EVENT_PROPAGATE;
        this.onPaste(entry, this.pasteTarget);
        return Clutter.EVENT_STOP;
    }

    _keyPress(event) {
        const symbol = event.get_key_symbol();
        if (symbol === Clutter.KEY_Escape) {
            this.close();
            return Clutter.EVENT_STOP;
        }
        if (symbol === Clutter.KEY_Up || symbol === Clutter.KEY_Down) {
            const focus = global.stage.get_key_focus();
            const entries = this.history.entries;
            const index = entries.findIndex(entry => focus && this.rows.get(entry)?.container.contains(focus));
            const next = index < 0 ? 0 : index + (symbol === Clutter.KEY_Down ? 1 : -1);
            this._focus(Math.max(0, Math.min(entries.length - 1, next)));
            return Clutter.EVENT_STOP;
        }
        return Clutter.EVENT_PROPAGATE;
    }

    destroy() {
        this.close();
        this.rows.clear();
        this.overlay.destroy();
    }
}
