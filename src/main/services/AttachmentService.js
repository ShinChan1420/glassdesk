// Asana task attachments: pictures are cached per task in <userData>/attachments/<task>/, and a task's folder
// is deleted when the task hasn't been opened for 14 days (".opened" is touched on every open).
const fileSystem = require('fs');
const path = require('path');

function createAttachments({ root, asanaFetch, asanaToken, asanaApi }) {
  // Images are cached per task in userData/attachments/<task>/ ; a task's folder is deleted
  // when the task hasn't been opened for 14 days (".opened" is touched on every open).
  const IMAGE = /\.(png|jpe?g|gif|webp|bmp)$/i;
  const MIME = { png: 'image/png', jpg: 'image/jpeg', jpeg: 'image/jpeg', gif: 'image/gif', webp: 'image/webp', bmp: 'image/bmp' };
  const KEEP_DAYS = 14;

  function cleanAttachmentCache() {
    const root = root();
    if (!fileSystem.existsSync(root)) return;
    const cutoff = Date.now() - KEEP_DAYS * 86400000;
    for (const taskFolderName of fileSystem.readdirSync(root)) {
      const marker = path.join(root, taskFolderName, '.opened');
      const last = fileSystem.existsSync(marker) ? fileSystem.statSync(marker).mtimeMs : 0;
      if (last < cutoff) fileSystem.rmSync(path.join(root, taskFolderName), { recursive: true, force: true });
    }
  }

  async function taskAttachments(taskGid) {
    if (!/^\d+$/.test(taskGid)) throw new Error('Bad task id');
    const taskFolder = path.join(root(), taskGid);
    fileSystem.mkdirSync(taskFolder, { recursive: true });
    fileSystem.writeFileSync(path.join(taskFolder, '.opened'), new Date().toISOString()); // keep this task's pictures another 14 days
    const response = await asanaFetch(`/attachments?parent=${taskGid}&opt_fields=name,size,host,download_url,view_url,permanent_url,created_at`);
    const attachments = [];
    for (const attachment of response.data) {
      const extension = (attachment.name.match(IMAGE)?.[1] || '').toLowerCase();
      const item = { gid: attachment.gid, name: attachment.name, size: attachment.size || 0, url: attachment.permanent_url || attachment.view_url, isImage: !!extension };
      // ponytail: images over 8 MB stay links instead of previews
      if (extension && attachment.download_url && (attachment.size || 0) <= 8 * 1024 * 1024) {
        const file = path.join(taskFolder, `${attachment.gid}.${extension}`);
        try {
          if (!fileSystem.existsSync(file)) {
            const downloadResponse = await fetch(attachment.download_url); // short-lived signed link from Asana, no auth header needed
            if (!downloadResponse.ok) throw new Error(String(downloadResponse.status));
            fileSystem.writeFileSync(file, Buffer.from(await downloadResponse.arrayBuffer()));
          }
          item.dataUrl = `data:${MIME[extension]};base64,${fileSystem.readFileSync(file).toString('base64')}`;
        } catch { /* preview unavailable; the chip still links to Asana */ }
      }
      attachments.push(item);
    }
    return attachments;
  }

  // upload a pasted/dropped file to the task (multipart, so not through asanaFetch's JSON headers)
  async function uploadAttachment(taskGid, { name, type, base64 }) {
    if (!/^\d+$/.test(taskGid)) throw new Error('Bad task id');
    const fileBuffer = Buffer.from(base64, 'base64');
    if (fileBuffer.length > 25 * 1024 * 1024) throw new Error(`${name} is over 25 MB`);
    const form = new FormData();
    form.append('parent', taskGid);
    form.append('file', new Blob([fileBuffer], { type: type || 'application/octet-stream' }), name);
    const response = await fetch(`${asanaApi}/attachments?opt_fields=name,permanent_url`, { method: 'POST', headers: { Authorization: `Bearer ${asanaToken()}` }, body: form });
    const body = await response.json().catch(() => ({}));
    if (!response.ok) throw new Error(body.errors?.[0]?.message || `Upload failed (${response.status})`);
    // cache our own image straight away so it shows without downloading it back
    const extension = (name.match(IMAGE)?.[1] || '').toLowerCase();
    if (extension) { const taskFolder = path.join(root(), taskGid); fileSystem.mkdirSync(taskFolder, { recursive: true }); fileSystem.writeFileSync(path.join(taskFolder, `${body.data.gid}.${extension}`), fileBuffer); }
    return body.data;
  }

  return { cleanAttachmentCache, taskAttachments, uploadAttachment };
}

module.exports = { createAttachments };
