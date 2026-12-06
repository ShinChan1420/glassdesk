// Asana task attachments: pictures are cached per task in <userData>/attachments/<task>/, and a task's folder is deleted
// when the task hasn't been opened for 14 days (".opened" is touched on every open). Files you paste or drop on a
// comment are uploaded to the task.
const fs = require('fs');
const path = require('path');
const Http = require('../util/Http');

const IMAGE = /\.(png|jpe?g|gif|webp|bmp)$/i;
const MIME = { png: 'image/png', jpg: 'image/jpeg', jpeg: 'image/jpeg', gif: 'image/gif', webp: 'image/webp', bmp: 'image/bmp' };
const KEEP_DAYS = 14;
const PREVIEW_LIMIT = 8 * 1024 * 1024; // larger pictures stay links instead of previews
const UPLOAD_LIMIT = 25 * 1024 * 1024;

class AttachmentService {
  #root; #asana; #token; #api;

  // root(): the cache folder; asana(path, options): Asana's JSON API; token(): the Asana token; api: its base URL
  constructor({ root, asana, token, api }) { this.#root = root; this.#asana = asana; this.#token = token; this.#api = api; }

  static #checkTask(gid) { if (!/^\d+$/.test(String(gid))) throw new Error('Bad task id'); }
  #taskFolder(gid) { const folder = path.join(this.#root(), String(gid)); fs.mkdirSync(folder, { recursive: true }); return folder; }

  cleanCache() {
    const root = this.#root();
    if (!fs.existsSync(root)) return;
    const cutoff = Date.now() - KEEP_DAYS * 86400000;
    for (const name of fs.readdirSync(root)) {
      const marker = path.join(root, name, '.opened');
      const opened = fs.existsSync(marker) ? fs.statSync(marker).mtimeMs : 0;
      if (opened < cutoff) fs.rmSync(path.join(root, name), { recursive: true, force: true });
    }
  }

  async forTask(gid) {
    AttachmentService.#checkTask(gid);
    const folder = this.#taskFolder(gid);
    fs.writeFileSync(path.join(folder, '.opened'), new Date().toISOString()); // keep this task's pictures another 14 days
    const response = await this.#asana(`/attachments?parent=${gid}&opt_fields=name,size,host,download_url,view_url,permanent_url,created_at`);
    const attachments = [];
    for (const attachment of response.data) {
      const extension = (attachment.name.match(IMAGE)?.[1] || '').toLowerCase();
      const item = { gid: attachment.gid, name: attachment.name, size: attachment.size || 0, url: attachment.permanent_url || attachment.view_url, isImage: !!extension };
      if (extension && attachment.download_url && (attachment.size || 0) <= PREVIEW_LIMIT) {
        try { item.dataUrl = await AttachmentService.#preview(path.join(folder, `${attachment.gid}.${extension}`), attachment.download_url, extension); }
        catch { /* preview unavailable; the chip still links to Asana */ }
      }
      attachments.push(item);
    }
    return attachments;
  }
  // from the cache, or downloaded once (Asana's download link is short-lived and signed: no auth header needed)
  static async #preview(file, downloadUrl, extension) {
    if (!fs.existsSync(file)) {
      const response = await Http.send(downloadUrl, {}, { name: 'Asana', timeoutMilliseconds: 60 * 1000 });
      if (!response.ok) throw new Error(String(response.status));
      fs.writeFileSync(file, Buffer.from(await response.arrayBuffer()));
    }
    return `data:${MIME[extension]};base64,${fs.readFileSync(file).toString('base64')}`;
  }

  // a pasted or dropped file, uploaded to the task (multipart, so not through the JSON API helper)
  async upload(gid, { name, type, base64 }) {
    AttachmentService.#checkTask(gid);
    const bytes = Buffer.from(base64, 'base64');
    if (bytes.length > UPLOAD_LIMIT) throw new Error(`${name} is over 25 MB`);
    const form = new FormData();
    form.append('parent', gid);
    form.append('file', new Blob([bytes], { type: type || 'application/octet-stream' }), name);
    const response = await Http.send(`${this.#api}/attachments?opt_fields=name,permanent_url`, { method: 'POST', headers: { Authorization: `Bearer ${this.#token()}` }, body: form }, { name: 'Asana', timeoutMilliseconds: 2 * 60 * 1000 });
    const body = await response.json().catch(() => ({}));
    if (!response.ok) throw new Error(body.errors?.[0]?.message || `Upload failed (${response.status})`);
    // cache our own picture straight away so it shows without downloading it back
    const extension = (name.match(IMAGE)?.[1] || '').toLowerCase();
    if (extension) fs.writeFileSync(path.join(this.#taskFolder(gid), `${body.data.gid}.${extension}`), bytes);
    return body.data;
  }
}

module.exports = AttachmentService;
