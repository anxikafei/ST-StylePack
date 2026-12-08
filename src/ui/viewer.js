import { openModal } from './modal.js';
import { esc, tagList, kvTable, section, fmtTime } from './format.js';

function searchBox(placeholder) {
    return `<input class="text_pole stsp-search" type="search" placeholder="${esc(placeholder)}">`;
}

function wireSearch(container, renderRows) {
    const input = container.querySelector('.stsp-search');
    if (!input) return;
    input.addEventListener('input', () => renderRows(input.value.trim().toLowerCase()));
}

export function openPackViewer(pack, entry) {
    const stats = pack.derived.stats;
    const evidence = pack.derived.evidenceIndex.list;
    const stale = Boolean(pack._stale);

    openModal({
        title: `${pack.manifest.name} v${pack.manifest.version}${stale ? '（与索引不一致）' : ''}`,
        tabs: [
            {
                id: 'overview', label: '概览', render(c) {
                    const ev = stats.evidence;
                    c.innerHTML = [
                        kvTable([
                            ['包 ID', `<code>${esc(pack.manifest.id)}</code>`],
                            ['版本', esc(pack.manifest.version)],
                            ['schema', esc(pack.schemaVersion)],
                            ['语言', esc(pack.manifest.language) + (pack.readOnly ? ' ' + '<span class="stsp-badge is-warn">只读</span>' : '')],
                            ['导入时间', esc(fmtTime(pack.manifest._stylepack?.imported_at))],
                            ['内容哈希', `<code>${esc(pack.contentHash)}</code>`],
                            ['载荷摘要（payloadHash）', `<code>${esc(pack.payloadHash ?? '（未记录）')}</code>`],
                            ['原始五文件摘要', Object.keys(pack.manifest._stylepack?.source_files ?? {}).length ? '见下方"来源文件"' : '（没有原始散件摘要）'],
                            ['服务端文件', `<code>${esc(entry?.file ?? '')}</code>`],
                            ['核心文风', `${stats.chars.core} 字符（sha256 ${esc(pack.core.sha256.slice(0, 16))}…）`],
                            ['字符统计', `原文 ${stats.chars.samples} 字符 / 技法指令 ${stats.chars.instruction} 字符`],
                            ['资产计数', `技法 ${stats.counts.techniques} · 原文 ${stats.counts.samples} · 关联 ${stats.counts.links} · 证据 ${stats.counts.evidence}（可用 ${ev.usable}）`],
                            ['关联分布', `high ${stats.links.byRelevance.high} / medium ${stats.links.byRelevance.medium} / low ${stats.links.byRelevance.low}`],
                            ['证据匹配', `逐字 ${ev.exact} · 空白归一化 ${ev.normalized} · 未匹配 ${ev.none}`],
                            ['宏出现次数', `核心 ${stats.macroOccurrences.core} · 技法 ${stats.macroOccurrences.techniques} · 原文 ${stats.macroOccurrences.samples}`],
                            ['标签', tagList(pack.manifest.tags, 20) || '<span class="stsp-muted">无</span>'],
                            ['适用场景', (pack.manifest.recommended_for ?? []).map((x) => `<div>· ${esc(x)}</div>`).join('') || '<span class="stsp-muted">无</span>'],
                            ['已知局限', (pack.manifest.limitations ?? []).map((x) => `<div>· ${esc(x)}</div>`).join('') || '<span class="stsp-muted">无</span>'],
                        ]),
                        section('来源文件（原始五份）', pack.manifest._stylepack?.source_files
                            ? `<table class="stsp-table"><thead><tr><th>文件</th><th>字节</th><th>sha256</th></tr></thead><tbody>${Object.entries(pack.manifest._stylepack.source_files).map(([n, m]) => `<tr><td>${esc(n)}</td><td>${esc(String(m?.bytes ?? ''))}</td><td><code>${esc(String(m?.sha256 ?? '').slice(0, 20))}…</code></td></tr>`).join('')}</tbody></table>`
                            : '<span class="stsp-muted">无</span>'),
                        section('章节分布', `<table class="stsp-table"><thead><tr><th>章节</th><th>原文条数</th><th>字符数</th></tr></thead><tbody>${stats.chapters.map((ch) => `<tr><td>${esc(ch.chapter)}</td><td>${ch.samples}</td><td>${ch.chars}</td></tr>`).join('')}</tbody></table>`),
                        section('孤立资产', `原文：${stats.isolated.samples.map(esc).join(', ') || '无'}<br>技法：${stats.isolated.techniques.map(esc).join(', ') || '无'}`),
                        stats.duplicateTexts.length ? section('重复正文', stats.duplicateTexts.map((d) => esc(d.ids.join(', '))).join('<br>')) : '',
                    ].join('');
                },
            },
            { id: 'core', label: '核心文风', render(c) { c.innerHTML = `<p class="stsp-muted">${stats.chars.core} 字符 · 原样保存，未做任何改写</p><div class="stsp-pre">${esc(pack.core.text)}</div>`; } },
            {
                id: 'techniques', label: `技法 (${pack.techniques.length})`, render(c) {
                    c.innerHTML = searchBox('搜索技法：名称 / id / 分类 / 标签') + '<div id="stsp-tech-rows"></div>';
                    const rows = c.querySelector('#stsp-tech-rows');
                    const draw = (q = '') => {
                        const list = pack.techniques.filter((t) => !q || [t.id, t.name, t.category, t.instruction, ...(t.technique_tags ?? []), ...(t.scene_tags ?? [])].join(' ').toLowerCase().includes(q));
                        rows.innerHTML = list.map((t) => `
                            <div class="stsp-item">
                              <h5>${esc(t.name)} <span class="stsp-muted">${esc(t.id)} · ${esc(t.category)}</span> <span class="stsp-badge">${esc(t.confidence)}</span></h5>
                              <div>${tagList(t.scene_tags)}${tagList(t.emotion_tags)}${tagList(t.technique_tags)}</div>
                              <div style="margin-top:4px"><b>指令：</b>${esc(t.instruction)}</div>
                              ${t.trigger ? `<div><b>适用：</b>${esc(t.trigger)}</div>` : ''}
                              ${t.avoid_when ? `<div><b>避免：</b>${esc(t.avoid_when)}</div>` : ''}
                              ${(t.avoid ?? []).length ? `<div><b>禁止写法：</b>${t.avoid.map((x) => `<div>· ${esc(x)}</div>`).join('')}</div>` : ''}
                              <div class="stsp-muted" style="margin-top:4px">证据 ${t.evidence.length} 条 · 关联样本 ${(pack.derived.linkMap.techniqueToSamples.get(t.id) ?? []).length} 条</div>
                            </div>`).join('') || '<div class="stsp-muted">没有匹配项</div>';
                    };
                    draw();
                    wireSearch(c, draw);
                },
            },
            {
                id: 'samples', label: `原文 (${pack.samples.length})`, render(c) {
                    c.innerHTML = searchBox('搜索原文：id / 章节 / 标签 / 检索描述 / 正文') + '<div id="stsp-sample-rows"></div>';
                    const rows = c.querySelector('#stsp-sample-rows');
                    const draw = (q = '') => {
                        const list = pack.samples.filter((s) => !q || [s.id, s.source.chapter, s.retrieval_text, s.perspective, s.pacing, s.text, ...(s.scene_tags ?? []), ...(s.technique_tags ?? [])].join(' ').toLowerCase().includes(q));
                        rows.innerHTML = list.map((s) => `
                            <div class="stsp-item">
                              <h5>${esc(s.id)} <span class="stsp-muted">${esc(s.source.chapter)} · ${esc(s.perspective)} · ${esc(s.pacing)}</span> <span class="stsp-badge">${esc(s.quality)}</span></h5>
                              <div>${tagList(s.scene_tags)}${tagList(s.emotion_tags)}${tagList(s.technique_tags)}</div>
                              <div style="margin-top:4px" class="stsp-muted">${esc(s.retrieval_text)}</div>
                              <div class="stsp-muted" style="margin-top:4px">${esc(s.source.locator)} · 关联技法 ${(pack.derived.linkMap.sampleToTechniques.get(s.id) ?? []).length} 条 · ${String(s.text).length} 字符</div>
                              <details style="margin-top:4px"><summary>查看正文</summary><div class="stsp-pre">${esc(s.text)}</div></details>
                            </div>`).join('') || '<div class="stsp-muted">没有匹配项</div>';
                    };
                    draw();
                    wireSearch(c, draw);
                },
            },
            {
                id: 'links', label: `关联 (${pack.links.length})`, render(c) {
                    c.innerHTML = searchBox('搜索关联：技法 / 样本 / 理由') + '<div class="stsp-tablewrap"><div id="stsp-link-rows"></div></div>';
                    const rows = c.querySelector('#stsp-link-rows');
                    const draw = (q = '') => {
                        const list = pack.links.filter((l) => {
                            if (!q) return true;
                            const t = pack.derived.idMap.techniques.get(l.technique_id);
                            return [l.technique_id, l.sample_id, l.reason, t?.name].join(' ').toLowerCase().includes(q);
                        });
                        rows.innerHTML = `<table class="stsp-table"><thead><tr><th>技法</th><th>原文</th><th>强度</th><th>理由</th></tr></thead><tbody>${list.map((l) => {
                            const t = pack.derived.idMap.techniques.get(l.technique_id);
                            return `<tr><td>${esc(t?.name ?? '')}<br><span class="stsp-muted">${esc(l.technique_id)}</span></td><td>${esc(l.sample_id)}</td><td>${esc(l.relevance)}</td><td>${esc(l.reason)}</td></tr>`;
                        }).join('')}</tbody></table>`;
                    };
                    draw();
                    wireSearch(c, draw);
                },
            },
            {
                id: 'evidence', label: `证据 (${evidence.length})`, render(c) {
                    c.innerHTML = `<p class="stsp-muted">共 ${evidence.length} 条；可用（逐字/归一化命中且 ≥8 字符）${evidence.filter((e) => e.usable).length} 条。判定在导入时完成，未修改原始资产。</p>
                    <div class="stsp-tablewrap"><table class="stsp-table"><thead><tr><th>技法</th><th>章节</th><th>引文</th><th>溯源</th><th>匹配</th><th>样本</th><th>原文范围</th><th>可用</th></tr></thead><tbody>${evidence.map((e) => `<tr>
                      <td>${esc(e.techniqueId)}</td><td>${esc(e.chapter)}</td><td>${esc(e.locator)}</td>
                      <td>${esc(e.provenance)}</td><td>${esc(e.matchType === 'exact' ? '逐字' : e.matchType === 'normalized' ? '空白归一化' : '未匹配')}</td>
                      <td>${esc(e.sampleId ?? '—')}</td><td>${e.rangeStart == null ? '—' : `${e.rangeStart}–${e.rangeEnd}`}</td>
                      <td>${e.usable ? '<span class="stsp-ok">是</span>' : '<span class="stsp-muted">否</span>'}</td></tr>`).join('')}</tbody></table></div>`;
                },
            },
        ],
    });
}
