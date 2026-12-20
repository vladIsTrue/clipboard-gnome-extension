import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import Meta from 'gi://Meta';

export const LIMIT = 20;
export const CLIPBOARD = Meta.SelectionType.SELECTION_CLIPBOARD;

const PRIORITY = GLib.PRIORITY_DEFAULT;
const ENTRY_ID = /^\d{16}-[0-9a-f-]{36}$/;
const X11_PROTOCOL = new Set([
    'TARGETS', 'TIMESTAMP', 'MULTIPLE', 'SAVE_TARGETS', 'INCR', 'DELETE',
]);

Gio._promisify(Gio.File.prototype, 'read_async', 'read_finish');
Gio._promisify(Gio.InputStream.prototype, 'read_bytes_async', 'read_bytes_finish');
Gio._promisify(Gio.OutputStream.prototype, 'splice_async', 'splice_finish');

function removeDirectory(directory) {
    try {
        const children = directory.enumerate_children(
            'standard::name', Gio.FileQueryInfoFlags.NOFOLLOW_SYMLINKS, null);
        try {
            for (let child; (child = children.next_file(null));)
                directory.get_child(child.get_name()).delete(null);
        } finally {
            children.close(null);
        }
        directory.delete(null);
    } catch (error) {
        if (!error.matches(Gio.IOErrorEnum, Gio.IOErrorEnum.NOT_FOUND))
            logError(error, 'Clipboard: removing entry');
    }
}

function formatsFor(types) {
    return [...new Set(types ?? [])].filter(type => type && !X11_PROTOCOL.has(type));
}

function readSelection(source, type, cancellable) {
    return new Promise((resolve, reject) => {
        source.read_async(type, cancellable, (owner, result) => {
            try {
                resolve(owner.read_finish(result));
            } catch (error) {
                reject(error);
            }
        });
    });
}

function transferCurrent(selection, type, output, cancellable) {
    return new Promise((resolve, reject) => {
        selection.transfer_async(CLIPBOARD, type, -1, output, cancellable, (sel, result) => {
            try {
                sel.transfer_finish(result);
                resolve();
            } catch (error) {
                reject(error);
            }
        });
    });
}

async function saveFormat(selection, source, directory, type, index, cancellable) {
    const file = directory.get_child(`payload-${index}`);
    // Request streams from the exact owner before yielding to a later clipboard event.
    const input = source ? await readSelection(source, type, cancellable) : null;
    let output;
    try {
        output = file.create(Gio.FileCreateFlags.PRIVATE, cancellable);
        if (input) {
            await output.splice_async(input, Gio.OutputStreamSpliceFlags.CLOSE_SOURCE |
                Gio.OutputStreamSpliceFlags.CLOSE_TARGET, PRIORITY, cancellable);
        } else {
            await transferCurrent(selection, type, output, cancellable);
            output.close(null);
        }
    } catch (error) {
        if (output && !output.is_closed())
            output.close(null);
        if (input && !input.is_closed())
            input.close(null);
        if (file.query_exists(null))
            file.delete(null);
        throw error;
    }
    return {type, name: file.get_basename()};
}

export class History {
    constructor(selection, onChange, onError) {
        this.selection = selection;
        this.onChange = onChange;
        this.onError = onError;
        this.pending = new Map();
        this.entries = [];
        this.lastTime = 0;
        this.root = Gio.File.new_for_path(GLib.build_filenamev([
            GLib.get_user_data_dir(), 'clipboard-ribbon',
        ]));
        if (GLib.mkdir_with_parents(this.root.get_path(), 0o700) !== 0)
            throw new Error('Could not create the clipboard history directory');
        this._load();
    }

    _load() {
        const children = this.root.enumerate_children(
            'standard::name,standard::type', Gio.FileQueryInfoFlags.NOFOLLOW_SYMLINKS, null);
        try {
            for (let info; (info = children.next_file(null));) {
                const name = info.get_name();
                const directory = this.root.get_child(name);
                if (info.get_file_type() !== Gio.FileType.DIRECTORY)
                    continue;
                if (name.startsWith('.pending-') && ENTRY_ID.test(name.slice(9))) {
                    removeDirectory(directory);
                    continue;
                }
                if (!name.startsWith('entry-') || !ENTRY_ID.test(name.slice(6)))
                    continue;
                try {
                    const [, bytes] = directory.get_child('entry.json').load_contents(null);
                    const metadata = JSON.parse(new TextDecoder().decode(bytes));
                    const formats = metadata.formats.filter(({type, name: payload}) =>
                        typeof type === 'string' && /^payload-\d+$/.test(payload) &&
                        directory.get_child(payload).query_exists(null));
                    if (formats.length) {
                        this.entries.push({
                            id: name.slice(6), directory, formats,
                            missing: Number(metadata.missing || 0) + metadata.formats.length - formats.length,
                        });
                    }
                } catch (error) {
                    logError(error, 'Clipboard: loading entry');
                }
            }
        } finally {
            children.close(null);
        }
        this._trim();
        if (this.entries.length)
            this.lastTime = Number(this.entries[0].id.slice(0, 16));
    }

    _trim() {
        this.entries.sort((a, b) => b.id.localeCompare(a.id));
        for (const entry of this.entries.splice(LIMIT))
            removeDirectory(entry.directory);
    }

    async capture(source) {
        const types = formatsFor(source ? source.get_mimetypes() :
            this.selection.get_mimetypes(CLIPBOARD));
        if (!types.length)
            return;

        this.lastTime = Math.max(GLib.get_real_time(), this.lastTime + 1);
        const id = `${String(this.lastTime).padStart(16, '0')}-${GLib.uuid_string_random()}`;
        const staging = this.root.get_child(`.pending-${id}`);
        const directory = this.root.get_child(`entry-${id}`);
        const cancellable = new Gio.Cancellable();
        this.pending.set(id, cancellable);
        let timeout = GLib.timeout_add_seconds(PRIORITY, 120, () => {
            timeout = 0;
            cancellable.cancel();
            return GLib.SOURCE_REMOVE;
        });

        try {
            staging.make_directory(null);
            const results = await Promise.allSettled(types.map((type, index) =>
                saveFormat(this.selection, source, staging, type, index, cancellable)));
            if (!this.pending.has(id))
                return;
            const formats = results.filter(result => result.status === 'fulfilled')
                .map(result => result.value);
            if (!formats.length) {
                this.onError('The source did not provide clipboard data');
                return;
            }

            const missing = types.length - formats.length;
            staging.get_child('entry.json').replace_contents(
                new TextEncoder().encode(JSON.stringify({formats, missing})),
                null, false, Gio.FileCreateFlags.PRIVATE, null);
            staging.move(directory, Gio.FileCopyFlags.NONE, null, null);
            this.entries.push({id, directory, formats, missing});
            this._trim();
            this.onChange();
        } catch (error) {
            if (this.pending.has(id)) {
                logError(error, 'Clipboard: saving entry');
                this.onError('Could not save the clipboard item');
            }
        } finally {
            if (timeout)
                GLib.source_remove(timeout);
            this.pending.delete(id);
            removeDirectory(staging);
        }
    }

    remove(entry) {
        this.entries = this.entries.filter(item => item !== entry);
        removeDirectory(entry.directory);
        this.onChange();
    }

    destroy() {
        for (const cancellable of this.pending.values())
            cancellable.cancel();
        this.pending.clear();
    }
}

export async function readSample(file, size = 4096) {
    const stream = await file.read_async(PRIORITY, null);
    try {
        const bytes = await stream.read_bytes_async(size, PRIORITY, null);
        return new TextDecoder().decode(bytes.get_data() ?? new Uint8Array());
    } finally {
        stream.close(null);
    }
}
