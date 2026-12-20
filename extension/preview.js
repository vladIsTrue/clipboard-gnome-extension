import Gio from 'gi://Gio';
import GLib from 'gi://GLib';

import {readSample} from './history.js';

const ICONS = {
    text: 'text-x-generic-symbolic',
    link: 'insert-link-symbolic',
    image: 'image-x-generic-symbolic',
    video: 'video-x-generic-symbolic',
    audio: 'audio-x-generic-symbolic',
    files: 'folder-symbolic',
    data: 'edit-copy-symbolic',
};

const MEDIA = new Set(['image', 'video', 'audio']);
const TEXT_FORMATS = ['text/plain;charset=utf-8', 'text/plain', 'UTF8_STRING', 'TEXT', 'STRING'];
const PRIORITY = GLib.PRIORITY_DEFAULT;

Gio._promisify(Gio.File.prototype, 'query_info_async', 'query_info_finish');
Gio._promisify(Gio.Subprocess.prototype, 'wait_check_async', 'wait_check_finish');

function description(kind, detail = '', mediaFile = null) {
    return {kind, detail, mediaFile, icon: ICONS[kind]};
}

function typeWithoutParameters(type) {
    return type.toLowerCase().split(';')[0];
}

function mediaKind(contentType) {
    const kind = contentType.split('/')[0];
    return MEDIA.has(kind) ? kind : null;
}

function uriLines(text) {
    return text.split(/\r?\n/).map(line => line.trim()).filter(line =>
        /^[a-z][a-z\d+.-]*:/i.test(line));
}

export async function describe(entry) {
    const {formats, directory} = entry;
    const find = type => formats.find(format => format.type.toLowerCase() === type.toLowerCase());
    const sample = format => readSample(directory.get_child(format.name));
    const uri = find('text/uri-list') ?? find('x-special/gnome-copied-files') ??
        find('application/x-kde4-urilist');
    if (uri) {
        const links = uriLines(await sample(uri));
        const local = links.filter(link => /^file:\/\//i.test(link))
            .map(link => Gio.File.new_for_uri(link)).filter(file => file.is_native());
        if (local.length) {
            const file = local[0];
            const basename = file.get_basename();
            const [type] = Gio.content_type_guess(basename, null);
            const kind = mediaKind(Gio.content_type_get_mime_type(type));
            if (links.length === 1 && kind)
                return description(kind, basename, file);
            return description('files', local.slice(0, 3).map(item => item.get_basename()).join('\n'));
        }
        if (links.length)
            return description('link', links.join('\n'));
    }

    const media = formats.find(({type}) => mediaKind(typeWithoutParameters(type)));
    if (media) {
        const type = typeWithoutParameters(media.type);
        return description(mediaKind(type), '', directory.get_child(media.name));
    }

    const text = TEXT_FORMATS.map(find).find(Boolean) ??
        formats.find(({type}) => typeWithoutParameters(type) === 'text/plain') ??
        find('text/html') ?? find('text/markdown');
    if (text) {
        let snippet = (await sample(text)).replaceAll('\0', '').trim();
        if (typeWithoutParameters(text.type) === 'text/html')
            snippet = snippet.replace(/<[^>]*>/g, ' ').replace(/\s+/g, ' ').trim();
        const kind = /^https?:\/\/\S+$/i.test(snippet) ? 'link' : 'text';
        return description(kind, snippet);
    }
    return description('data');
}

export class Thumbnails {
    constructor() {
        this.ffmpeg = GLib.find_program_in_path('ffmpeg');
        this.cancellable = new Gio.Cancellable();
        this.process = null;
        this.queue = Promise.resolve();
    }

    get(entry, info) {
        const work = this.queue.then(() => this._generate(entry, info));
        this.queue = work.catch(() => null);
        return this.queue;
    }

    async _generate(entry, info) {
        const {mediaFile, kind} = info;
        if (!mediaFile || this.cancellable.is_cancelled())
            return null;

        const target = entry.directory.get_child('preview.png');
        if (target.query_exists(null))
            return target;

        const fileInfo = await mediaFile.query_info_async('standard::type',
            Gio.FileQueryInfoFlags.NONE, PRIORITY, this.cancellable);
        if (fileInfo.get_file_type() !== Gio.FileType.REGULAR)
            return null;
        if (kind === 'image')
            return mediaFile;
        if (!this.ffmpeg)
            return null;

        const audio = kind === 'audio';
        const filter = audio
            ? ['-filter_complex', 'volume=4,showwavespic=s=320x58:colors=83E5CD']
            : ['-map', '0:v:0', '-vf', 'scale=320:150:force_original_aspect_ratio=decrease'];
        const temporary = entry.directory.get_child('preview.tmp');
        const args = [
            this.ffmpeg, '-nostdin', '-loglevel', 'error', '-protocol_whitelist', 'file',
            '-threads', '1', '-filter_threads', '1', '-filter_complex_threads', '1',
            ...(audio ? ['-t', '12'] : []), '-i', mediaFile.get_path(), ...filter,
            '-frames:v', '1', '-threads', '1',
            '-y', '-f', 'image2', '-c:v', 'png', temporary.get_path(),
        ];
        const process = Gio.Subprocess.new(args,
            Gio.SubprocessFlags.STDOUT_SILENCE | Gio.SubprocessFlags.STDERR_SILENCE);
        this.process = process;
        let timeout = GLib.timeout_add_seconds(PRIORITY, 8, () => {
            timeout = 0;
            process.force_exit();
            return GLib.SOURCE_REMOVE;
        });
        try {
            await process.wait_check_async(this.cancellable);
            temporary.move(target, Gio.FileCopyFlags.OVERWRITE, null, null);
            return target;
        } finally {
            if (timeout)
                GLib.source_remove(timeout);
            this.process = null;
            if (temporary.query_exists(null))
                temporary.delete(null);
        }
    }

    destroy() {
        this.cancellable.cancel();
        this.process?.force_exit();
    }
}
