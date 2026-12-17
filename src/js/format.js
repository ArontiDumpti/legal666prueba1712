const statusName = {
    indexed: 'Indexado',
    uploaded: 'Cargado',
    stored: 'Guardado',
    processing: 'Procesando',
    review: 'En revisión',
    open: 'Abierto',
    in_review: 'En revisión',
    closed: 'Cerrado',
    draft: 'Borrador',
    failed: 'Error',
    archived: 'Archivado',
};

function foldSearchChar(char) {
    return char.toLocaleLowerCase('es').replace(/[áà]/g, 'a').replace(/[éè]/g, 'e').replace(/[íì]/g, 'i').replace(/[óò]/g, 'o').replace(/[úùü]/g, 'u').replace(/ñ/g, 'n');
}

function isSearchWordChar(char) {
    return /[\p{L}\p{N}]/u.test(char || '');
}

export function emphasize(value = '', terms = []) {
    const chars = Array.from(String(value || ''));
    if (!chars.length) return '';
    const folded = chars.map(foldSearchChar);
    const needles = [...new Set(terms.flatMap((term) => Array.from(String(term || '')).length ? [Array.from(String(term)).map(foldSearchChar).join('')] : []))]
        .map((needle) => needle.trim())
        .filter((needle) => needle.length >= 2)
        .sort((left, right) => right.length - left.length);
    const mask = new Array(chars.length).fill(false);
    const haystack = folded.join('');
    needles.forEach((needle) => {
        let from = 0;
        while (from < haystack.length) {
            const at = haystack.indexOf(needle, from);
            if (at < 0) break;
            const end = at + Array.from(needle).length;
            const before = at === 0 ? '' : folded[at - 1];
            const after = folded[end] || '';
            if (!isSearchWordChar(before) && !isSearchWordChar(after)) {
                for (let index = at; index < end && index < mask.length; index += 1) mask[index] = true;
            }
            from = at + 1;
        }
    });
    let html = '';
    let open = false;
    chars.forEach((char, index) => {
        if (mask[index] && !open) {
            html += '<strong class="search-hit">';
            open = true;
        }
        if (!mask[index] && open) {
            html += '</strong>';
            open = false;
        }
        html += escapeHtml(char);
    });
    if (open) html += '</strong>';
    return html;
}

export function escapeHtml(value = '') {
    return String(value).replace(/[&<>"']/g, (char) => ({
        '&': '&amp;',
        '<': '&lt;',
        '>': '&gt;',
        '"': '&quot;',
        "'": '&#39;',
    })[char]);
}

export function initials(name = '') {
    return name.split(' ').map((part) => part[0]).filter(Boolean).slice(0, 2).join('').toUpperCase();
}

export function formatWhen(value) {
    const date = new Date(value || '');
    if (Number.isNaN(date.getTime())) return '—';
    return date.toLocaleString('es', { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' });
}

export function pill(status) {
    return `<span class="status-pill ${escapeHtml(status)}">${escapeHtml(statusName[status] || status)}</span>`;
}

/** Texto del asistente: se escapa primero y solo se admite un Markdown corto. */
export function renderChatMarkdown(value = '') {
    const inline = (text) => escapeHtml(text)
        .replace(/`([^`]+)`/g, '<code>$1</code>')
        .replace(/\*\*([^*]+)\*\*/g, '<strong>$1</strong>')
        .replace(/(^|[^*])\*([^*]+)\*/g, '$1<em>$2</em>');
    const html = [];
    let list = null;
    const flushList = () => {
        if (!list) return;
        html.push(`<${list.type}>${list.items.join('')}</${list.type}>`);
        list = null;
    };
    String(value || '').replace(/\r\n/g, '\n').split('\n').forEach((line) => {
        const bullet = line.match(/^\s*[-*]\s+(.+)$/);
        const numbered = line.match(/^\s*\d+\.\s+(.+)$/);
        if (bullet || numbered) {
            const type = bullet ? 'ul' : 'ol';
            if (!list || list.type !== type) {
                flushList();
                list = { type, items: [] };
            }
            list.items.push(`<li>${inline((bullet || numbered)[1])}</li>`);
            return;
        }
        flushList();
        if (!line.trim()) return;
        const heading = line.match(/^(#{1,3})\s+(.+)$/);
        if (heading) {
            html.push(`<h3>${inline(heading[2])}</h3>`);
            return;
        }
        html.push(`<p>${inline(line)}</p>`);
    });
    flushList();
    return html.join('');
}
