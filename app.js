/**
 * BaseClaw Testing Console — Client Application
 *
 * Manages: text chat, voice recording/playback, file attachments,
 * live call (WebSocket), agent flow visualization, HITL, and health polling.
 */

// ═══════════════════════════════════════════════════════════
// Configuration
// ═══════════════════════════════════════════════════════════
const API_BASE = window.__BASECLAW_API_URL || window.location.origin;
const WS_BASE = API_BASE.replace(/^http/, 'ws');
const HEALTH_POLL_INTERVAL = 10_000;
const HITL_POLL_INTERVAL = 5_000;

// Agent metadata
const AGENTS = {
    conversation: { color: '#3b82f6', emoji: '💬', label: 'Conversation' },
    ideation: { color: '#a855f7', emoji: '💡', label: 'Ideation' },
    planning: { color: '#10b981', emoji: '📋', label: 'Planning' },
    execution: { color: '#f59e0b', emoji: '⚡', label: 'Execution' },
    reviewer: { color: '#ef4444', emoji: '🔍', label: 'Reviewer' },
};

// ═══════════════════════════════════════════════════════════
// Utility helpers
// ═══════════════════════════════════════════════════════════
function $(sel) { return document.querySelector(sel); }
function $$(sel) { return document.querySelectorAll(sel); }
function escapeHtml(str) {
    const div = document.createElement('div');
    div.textContent = str;
    return div.innerHTML;
}
function formatTime(ms) {
    const s = Math.floor(ms / 1000);
    const m = Math.floor(s / 60);
    return `${String(m).padStart(2, '0')}:${String(s % 60).padStart(2, '0')}`;
}
function now() { return new Date().toLocaleTimeString('en-US', { hour12: false }); }
function normalizeMarkdownLine(text) {
    return String(text || '')
        .replace(/\[([^\]]+)\]\([^)]+\)/g, '$1')
        .replace(/[*_`]/g, '')
        .replace(/^\s*>\s?/, '')
        .trim();
}
function stripListMarker(text) {
    return String(text || '').replace(/^\s*(?:\d+[\.\)]|[-*•])\s+/, '').trim();
}
function normalizeWidgetOption(option) {
    if (typeof option === 'string') {
        return { label: option, description: '' };
    }
    if (option && typeof option === 'object') {
        return {
            label: String(option.label || option.value || option.title || ''),
            description: String(option.description || ''),
        };
    }
    return { label: String(option || ''), description: '' };
}
function getWidgetOptionLabel(option) {
    return normalizeWidgetOption(option).label;
}
function sanitizeOptionLabel(text) {
    return normalizeMarkdownLine(text)
        .replace(/^\(?\s*(?:e\.g\.,?\s*|for example:?\s*)/i, '')
        .replace(/\betc\b\.?/gi, '')
        .replace(/[()]/g, '')
        .replace(/[,:;.\s]+$/g, '')
        .trim();
}
function uniqueNonEmpty(values) {
    const seen = new Set();
    const out = [];
    for (const value of values || []) {
        const clean = String(value || '').trim();
        const key = clean.toLowerCase();
        if (!clean || seen.has(key)) continue;
        seen.add(key);
        out.push(clean);
    }
    return out;
}
function truncateText(text, max = 700) {
    const clean = String(text || '').trim();
    if (clean.length <= max) return clean;
    return `${clean.slice(0, max).trimEnd()}…`;
}
async function refreshBranchBadge() {
    const badgeEl = $('#status-branch-badge');
    if (!badgeEl) return;

    try {
        const res = await fetch('/__console_meta', { cache: 'no-store' });
        if (!res.ok) throw new Error(`Meta request failed: ${res.status}`);

        const data = await res.json();
        const branch = String(data.branch || '').trim();
        if (!branch) {
            badgeEl.hidden = true;
            return;
        }

        badgeEl.textContent = `Branch: ${branch}`;
        badgeEl.title = data.repoRoot ? `Loaded from ${data.repoRoot}` : `Loaded from ${branch}`;
        badgeEl.hidden = false;
    } catch {
        badgeEl.hidden = true;
    }
}
function extractLeadParagraph(text) {
    const paragraphs = String(text || '')
        .replace(/\r/g, '')
        .split(/\n\s*\n/)
        .map((part) => normalizeMarkdownLine(part))
        .filter(Boolean);
    return paragraphs[0] || '';
}
function inferWidgetStatus(text) {
    const lower = String(text || '').toLowerCase();
    if (/(error|failed|failure|rejected|critical|blocked)/.test(lower)) return 'error';
    if (/(warning|risk|needs|pending|follow-up|clarify|issue)/.test(lower)) return 'warning';
    return 'success';
}
function extractInlineChoiceOptions(text) {
    const matches = [...String(text || '').matchAll(/\(([^()]+)\)/g)];
    for (const match of matches) {
        const raw = String(match[1] || '').replace(/[?]+$/g, '').trim();
        if (!raw) continue;
        const parts = raw.split(/\s*,\s*|\s*\/\s*|\s+\bor\b\s+/i)
            .map((part) => sanitizeOptionLabel(part))
            .filter(Boolean);

        const avgWords = parts.length
            ? parts.reduce((sum, part) => sum + part.split(/\s+/).filter(Boolean).length, 0) / parts.length
            : 0;
        const looksInstructional = /(number of|details?|dimensions?|for example|e\.g\.)/i.test(raw);
        const hasLongPart = parts.some((part) => part.length > 32);

        if (parts.length >= 2 && parts.length <= 6 && avgWords <= 4 && !looksInstructional && !hasLongPart) {
            return uniqueNonEmpty(parts).slice(0, 5);
        }
    }
    return [];
}
function cleanQuestionText(text) {
    const normalized = normalizeMarkdownLine(stripListMarker(text));
    const questionMarkIndex = normalized.indexOf('?');
    if (questionMarkIndex !== -1) {
        return normalized.slice(0, questionMarkIndex + 1).trim();
    }
    return normalized.replace(/\s*\([^)]*\)\s*$/, '').trim();
}
function extractQuestionText(text) {
    const normalized = normalizeMarkdownLine(stripListMarker(text));
    if (!normalized) return '';

    const questionStart = normalized.search(/\b(what|which|who|when|where|why|how)\b/i);
    const candidate = questionStart >= 0 ? normalized.slice(questionStart) : normalized;
    return cleanQuestionText(candidate);
}
function buildQuestionFallbackOptions(question) {
    const lower = String(question || '').toLowerCase();

    if (/^what\b|^which\b/.test(lower)) {
        return ['I know my answer', 'I have a few ideas', 'I need suggestions', 'Not sure yet'];
    }
    if (/^how\b/.test(lower)) {
        return ['A little', 'Somewhat', 'A lot', 'Not sure yet'];
    }
    if (/^when\b/.test(lower)) {
        return ['Right away', 'Soon', 'Later', 'Still exploring'];
    }
    if (/^who\b/.test(lower)) {
        return ['Just me', 'A small group', 'A broader audience', 'Still deciding'];
    }

    return ['I have a clear answer', 'I have a few ideas', 'I need suggestions', 'Not sure yet'];
}
function looksLikeQuestionPrompt(text) {
    const clean = normalizeMarkdownLine(text);
    if (!clean) return false;
    return clean.includes('?') || /^(what|which|who|when|where|why|how)\b/i.test(clean);
}
function isOptionCoherentForQuestion(_question, option) {
    const clean = sanitizeOptionLabel(option);
    if (!clean) return false;
    if (looksLikeQuestionPrompt(clean)) return false;
    const wordCount = clean.split(/\s+/).filter(Boolean).length;
    if (wordCount > 12) return false;
    if (clean.length > 80) return false;
    return true;
}
function resolveQuestionOptions(question, inlineOptions = [], bulletOptions = []) {
    const candidates = uniqueNonEmpty([
        ...(bulletOptions || []).map((option) => sanitizeOptionLabel(option)),
        ...(inlineOptions || []).map((option) => sanitizeOptionLabel(option)),
    ])
        .filter((option) => isOptionCoherentForQuestion(question, option))
        .filter(Boolean);

    if (candidates.length >= 2) {
        return candidates.slice(0, 5);
    }

    return buildQuestionFallbackOptions(question);
}
function normalizeCanvasWidgetPayload(widget) {
    if (!widget || widget.type !== 'ideation-question') return null;

    const questions = (Array.isArray(widget.questions) ? widget.questions : [])
        .map((item) => {
            const question = cleanQuestionText(item?.question || '');
            const seen = new Set();
            const options = (Array.isArray(item?.options) ? item.options : [])
                .map((option) => normalizeWidgetOption(option))
                .map((option) => ({
                    label: sanitizeOptionLabel(option.label),
                    description: normalizeMarkdownLine(option.description || ''),
                }))
                .filter((option) => {
                    const key = option.label.toLowerCase();
                    if (!option.label || seen.has(key)) return false;
                    if (!isOptionCoherentForQuestion(question, option.label)) return false;
                    seen.add(key);
                    return true;
                });

            if (!question || options.length < 2) return null;
            return { question, options };
        })
        .filter(Boolean);

    if (questions.length === 0) return null;

    return {
        type: 'ideation-question',
        title: normalizeMarkdownLine(widget.title || 'Ideation'),
        description: normalizeMarkdownLine(widget.description || ''),
        questions,
    };
}
function parseQuestionWidgetData(text) {
    const lines = String(text || '').replace(/\r/g, '').split('\n');
    const questions = [];
    const seenQuestions = new Set();
    let current = null;

    const addQuestion = (questionText, options = null) => {
        const question = extractQuestionText(questionText);
        const key = question.toLowerCase();
        if (!question || seenQuestions.has(key)) return null;
        seenQuestions.add(key);
        const entry = {
            question,
            inlineOptions: [],
            bulletOptions: [],
        };
        if (Array.isArray(options) && options.length > 0) {
            entry.inlineOptions = [...options];
        }
        questions.push(entry);
        return entry;
    };

    for (const rawLine of lines) {
        const normalized = normalizeMarkdownLine(rawLine);
        if (!normalized) {
            current = null;
            continue;
        }
        if (/^\s*#{1,6}\s/.test(rawLine)) {
            current = null;
            continue;
        }
        if (!normalized.includes('?') && /:$/.test(normalized)) {
            current = null;
            continue;
        }

        const numberedMatch = rawLine.match(/^\s*\d+[\.\)]\s+(.+)$/);
        const bulletMatch = rawLine.match(/^\s*[-*•]\s+(.+)$/);

        if (bulletMatch && current) {
            const optionText = sanitizeOptionLabel(bulletMatch[1]).replace(/[?]+$/g, '');
            if (optionText) current.bulletOptions = uniqueNonEmpty([...(current.bulletOptions || []), optionText]);
            continue;
        }

        const candidate = normalizeMarkdownLine(numberedMatch ? numberedMatch[1] : rawLine);
        if (!candidate.includes('?')) continue;

        current = addQuestion(candidate, extractInlineChoiceOptions(candidate));
    }

    const normalizedText = String(text || '')
        .replace(/\r/g, ' ')
        .replace(/\n+/g, ' ')
        .replace(/\s+/g, ' ')
        .trim();
    const inlineQuestionMatches = normalizedText.match(/[^?]{0,220}\?/g) || [];
    for (const match of inlineQuestionMatches) {
        if (!looksLikeQuestionPrompt(match)) continue;
        addQuestion(match);
    }

    if (questions.length === 0) return null;

    return {
        questions: questions.map((question) => ({
            question: question.question,
            options: resolveQuestionOptions(question.question, question.inlineOptions, question.bulletOptions),
        })),
    };
}
function splitPlanStepContent(content) {
    const clean = normalizeMarkdownLine(content).replace(/[•]+/g, '').trim();
    if (!clean) return { title: '', description: '' };

    const delimiterMatch = clean.match(/^(.{1,90}?)(?:\s*[:\-–—]\s+)(.+)$/);
    if (delimiterMatch) {
        return {
            title: delimiterMatch[1].trim(),
            description: delimiterMatch[2].trim(),
        };
    }

    const sentenceParts = clean.split(/(?<=[.!?])\s+/).filter(Boolean);
    if (sentenceParts.length > 1 && sentenceParts[0].length <= 90) {
        return {
            title: sentenceParts[0].replace(/[.!?]+$/g, '').trim(),
            description: sentenceParts.slice(1).join(' ').trim(),
        };
    }

    return { title: clean, description: '' };
}
function inferPlanMode(text, fallbackMode = '') {
    const lower = String(text || '').toLowerCase();
    if (/(parallel|concurrent|simultaneous|in parallel)/.test(lower)) return 'parallel';
    if (/(sequential|then|next|after|finally|first)/.test(lower)) return 'sequential';
    return fallbackMode || '';
}
function parsePlanWidgetData(text) {
    const raw = String(text || '').replace(/\r/g, '');
    if (!raw.trim()) return null;

    const titleMatch = raw.match(/^\s*#{1,3}\s+(.+)$/m);
    const title = normalizeMarkdownLine(titleMatch?.[1] || 'Execution plan');
    const summary = extractLeadParagraph(raw);
    const steps = [];
    let currentStep = null;
    let currentMode = '';
    let sawPlanSignal = /\b(plan|steps|roadmap|timeline|phase|approach)\b/i.test(raw);

    for (const rawLine of raw.split('\n')) {
        const normalized = normalizeMarkdownLine(rawLine);
        if (!normalized) continue;

        const headingMatch = rawLine.match(/^\s*#{1,6}\s+(.+)$/);
        if (headingMatch) {
            const heading = normalizeMarkdownLine(headingMatch[1]);
            currentMode = inferPlanMode(heading, currentMode);
            if (/(phase|steps|roadmap|timeline|plan|approach)/i.test(heading)) {
                sawPlanSignal = true;
            }
            continue;
        }

        // Top-level list item (numbered or unnumbered at root indent level)
        const topLevelMatch = rawLine.match(/^(?:\d+[.\)]|[-*•])\s+(.+)$/);
        // Sub-step (indented bullet under a top-level step)
        const subStepMatch = !topLevelMatch && rawLine.match(/^\s{2,}(?:[-*•]|\d+[.\)])\s+(.+)$/);

        if (topLevelMatch) {
            sawPlanSignal = true;
            const content = normalizeMarkdownLine(topLevelMatch[1]);
            const { title: stepTitle, description } = splitPlanStepContent(content);
            if (!stepTitle) continue;
            currentStep = {
                title: stepTitle,
                description,
                status: 'pending',
                mode: inferPlanMode(content, currentMode) || 'sequential',
                subSteps: [],
            };
            steps.push(currentStep);
            continue;
        }

        if (subStepMatch && currentStep) {
            const subContent = normalizeMarkdownLine(subStepMatch[1]);
            if (subContent) {
                currentStep.subSteps.push(subContent);
            }
            continue;
        }

        if (currentStep && !/^[-*•]/.test(rawLine.trim())) {
            currentStep.description = [currentStep.description, normalized].filter(Boolean).join(' ').trim();
        }
    }

    if (steps.length === 0) return null;
    if (steps.length === 1 && !sawPlanSignal) return null;

    // Smart grouping: only for extreme cases with 20+ steps
    if (steps.length > 20) {
        const groupSize = Math.ceil(steps.length / Math.min(Math.ceil(steps.length / 3), 8));
        const grouped = [];
        for (let g = 0; g < steps.length; g += groupSize) {
            const chunk = steps.slice(g, g + groupSize);
            if (chunk.length === 1) {
                grouped.push(chunk[0]);
            } else {
                grouped.push({
                    title: chunk[0].title,
                    description: chunk.map(s => s.title).join(', '),
                    status: 'pending',
                    mode: chunk[0].mode || 'sequential',
                    subSteps: chunk.map(s => s.title),
                });
            }
        }
        steps.length = 0;
        steps.push(...grouped);
    }

    const modes = new Set(steps.map((step) => step.mode).filter(Boolean));
    const executionMode = modes.has('parallel') && modes.has('sequential')
        ? 'hybrid'
        : modes.has('parallel')
            ? 'parallel'
            : 'sequential';

    return {
        title,
        summary: summary && summary !== title ? summary : '',
        executionMode,
        steps,
    };
}
function extractMarkdownSections(text) {
    const raw = String(text || '').replace(/\r/g, '');
    const lines = raw.split('\n');
    const sections = [];
    let current = null;

    for (const line of lines) {
        const headingMatch = line.match(/^\s*#{2,6}\s+(.+)$/);
        if (headingMatch) {
            if (current && current.content.trim()) sections.push(current);
            current = { title: normalizeMarkdownLine(headingMatch[1]), content: '' };
            continue;
        }

        if (current) {
            current.content += `${current.content ? '\n' : ''}${line}`;
        }
    }
    if (current && current.content.trim()) sections.push(current);
    if (sections.length > 0) {
        return sections.map((section) => ({
            title: section.title,
            content: section.content.trim(),
            status: inferWidgetStatus(`${section.title}\n${section.content}`),
        }));
    }

    const listItems = lines
        .map((line) => line.match(/^\s*(?:\d+[\.\)]|[-*•])\s+(.+)$/))
        .filter(Boolean)
        .map((match) => normalizeMarkdownLine(match[1]));

    if (listItems.length >= 2) {
        return listItems.map((item, index) => {
            const { title, description } = splitPlanStepContent(item);
            return {
                title: title || `Step ${index + 1}`,
                content: description || item,
                status: inferWidgetStatus(item),
            };
        });
    }

    return [];
}
function extractLatestAgentOutput(payload) {
    const messages = Array.isArray(payload?.messages) ? payload.messages : [];
    for (const msg of [...messages].reverse()) {
        const content = String(msg?.content || '').trim();
        if (content && !content.startsWith('[Reviewer]')) {
            return content;
        }
    }
    return '';
}
function buildWalkthroughWidgetData(text, traceSteps = []) {
    let sections = extractMarkdownSections(text);

    if (sections.length === 0 && Array.isArray(traceSteps) && traceSteps.length > 0) {
        sections = traceSteps.map((step, index) => {
            const payload = step.payload || {};
            const parts = [];
            if (step.description) parts.push(step.description);
            if (payload.taskContext) parts.push(`Task context: ${payload.taskContext}`);

            const contextBits = [];
            if (step.skills > 0) contextBits.push(`${step.skills} skills`);
            if (step.memories > 0) contextBits.push(`${step.memories} memories`);
            if (step.ragChunks > 0) contextBits.push(`${step.ragChunks} RAG chunks`);
            if (contextBits.length > 0) parts.push(`Loaded context: ${contextBits.join(', ')}`);

            const output = extractLatestAgentOutput(payload);
            if (output) parts.push(`Output:\n${truncateText(output, 900)}`);

            return {
                title: `${index + 1}. ${(AGENTS[step.agent] || AGENTS.conversation).label} — ${step.description || 'Processed'}`,
                content: parts.join('\n\n'),
                status: payload?.hitlState?.pending ? 'warning' : inferWidgetStatus(parts.join('\n')),
            };
        });
    }

    if (sections.length === 0 && String(text || '').trim()) {
        sections = [{
            title: 'Walkthrough',
            content: String(text || '').trim(),
            status: inferWidgetStatus(text),
        }];
    }

    if (sections.length === 0) return null;

    return {
        summary: extractLeadParagraph(text) || 'Detailed walkthrough ready.',
        sections,
    };
}
function buildQuestionAnswerMessage(questions, answers) {
    const lines = ['Here are my answers:'];
    questions.forEach((question, index) => {
        lines.push('');
        lines.push(`${index + 1}. ${question.question}`);
        lines.push(`Answer: ${answers[index] || ''}`);
    });
    return lines.join('\n');
}

// ═══════════════════════════════════════════════════════════
// Agent Flow Visualizer
// ═══════════════════════════════════════════════════════════
class AgentFlowVisualizer {
    constructor(canvasId) {
        this.canvas = document.getElementById('canvas-content') || document.getElementById(canvasId);
        this.activeAgent = null;
        this.routePath = [];
        // Node layout: percentage-based for responsive scaling
        this.nodeLayout = [
            { id: 'conversation', px: 0.50, py: 0.14, color: AGENTS.conversation.color, label: 'Conversation' },
            { id: 'ideation', px: 0.22, py: 0.38, color: AGENTS.ideation.color, label: 'Ideation' },
            { id: 'planning', px: 0.78, py: 0.38, color: AGENTS.planning.color, label: 'Planning' },
            { id: 'execution', px: 0.22, py: 0.65, color: AGENTS.execution.color, label: 'Execution' },
            { id: 'reviewer', px: 0.78, py: 0.65, color: AGENTS.reviewer.color, label: 'Reviewer' },
        ];
        this.edges = [
            ['conversation', 'ideation'], ['conversation', 'planning'],
            ['conversation', 'execution'], ['conversation', 'reviewer'],
            ['ideation', 'reviewer'], ['planning', 'reviewer'],
            ['execution', 'reviewer'], ['reviewer', 'conversation'],
            // Cross-agent routing
            ['ideation', 'planning'], ['ideation', 'execution'],
            ['planning', 'execution'], ['planning', 'ideation'],
            ['execution', 'planning'], ['execution', 'ideation'],
        ];
        this.nodeEls = {};
        this.panelEls = {};
        this.availableSkills = {}; // agentId → [{id, name, description, category}]
        this._expandedPanels = new Set(); // which panels are expanded
        this.init();
    }

    init() {
        // Edge SVG overlay
        this.edgeSvgContainer = document.createElement('div');
        this.edgeSvgContainer.className = 'canvas-edges';
        this.edgeSvg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
        this.edgeSvgContainer.appendChild(this.edgeSvg);
        this.canvas.appendChild(this.edgeSvgContainer);

        // Create HTML nodes
        for (const node of this.nodeLayout) {
            const el = document.createElement('div');
            el.className = 'agent-html-node';
            el.id = `node-${node.id}`;
            el.innerHTML = `
                <div class="agent-html-node__circle" style="color:${node.color};background:${node.color}"></div>
                <div class="agent-html-node__label">${node.label}</div>
            `;
            this.canvas.appendChild(el);
            this.nodeEls[node.id] = el;

            // Click handler: open canvas drawer for this node
            const circle = el.querySelector('.agent-html-node__circle');
            circle.style.cursor = 'pointer';
            circle.addEventListener('click', (e) => {
                e.stopPropagation();
                if (this.canvasDrawer) {
                    this.canvasDrawer.open(node.id, { color: node.color, label: node.label });
                }
            });

            // Context panel (floating, positioned by JS)
            const panel = document.createElement('div');
            panel.className = 'agent-context-panel';
            panel.id = `ctx-${node.id}`;
            panel.innerHTML = '<div class="agent-context-panel__empty" style="color:var(--text-muted);font-size:9px;">No context loaded</div>';
            this.canvas.appendChild(panel);
            this.panelEls[node.id] = panel;
        }

        // Route log (floating, bottom-left)
        this.routeLogEl = document.createElement('div');
        this.routeLogEl.className = 'route-log-float';
        this.routeLogEl.innerHTML = '<div class="route-log-float__title">Routing History</div>';
        this.routeLogEntries = document.createElement('div');
        this.routeLogEl.appendChild(this.routeLogEntries);
        this.canvas.appendChild(this.routeLogEl);

        // Initial layout
        this.layoutNodes();

        // Responsive via ResizeObserver
        this._ro = new ResizeObserver(() => this.layoutNodes());
        this._ro.observe(this.canvas);

        // Fetch all available skills per agent (for the skill explorer)
        this._fetchAvailableSkills();
    }

    layoutNodes() {
        const w = this.canvas.clientWidth;
        const h = this.canvas.clientHeight;
        if (!w || !h) return;

        // Position nodes
        const positions = {};
        for (const node of this.nodeLayout) {
            const el = this.nodeEls[node.id];
            const cx = w * node.px;
            const cy = h * node.py;
            el.style.left = `${cx - 28}px`;
            el.style.top = `${cy - 28}px`;
            positions[node.id] = { x: cx, y: cy };

            // Position context panel: offset to the right or left depending on position
            const panel = this.panelEls[node.id];
            if (node.px > 0.5) {
                panel.style.left = `${cx + 55}px`;
            } else if (node.px < 0.5) {
                panel.style.left = `${cx - 190}px`;
            } else {
                panel.style.left = `${cx + 55}px`;
            }
            panel.style.top = `${cy - 10}px`;
        }

        // Draw edges
        this.edgeSvg.innerHTML = '';
        this.edgeSvg.setAttribute('viewBox', `0 0 ${w} ${h}`);
        for (const [fromId, toId] of this.edges) {
            const from = positions[fromId];
            const to = positions[toId];
            if (!from || !to) continue;
            const line = document.createElementNS('http://www.w3.org/2000/svg', 'line');
            line.setAttribute('x1', from.x);
            line.setAttribute('y1', from.y);
            line.setAttribute('x2', to.x);
            line.setAttribute('y2', to.y);
            line.setAttribute('stroke', 'rgba(255,255,255,0.06)');
            line.setAttribute('stroke-width', '1');
            line.id = `edge-${fromId}-${toId}`;
            this.edgeSvg.appendChild(line);
        }
    }

    highlightAgent(agentId) {
        for (const node of this.nodeLayout) {
            const el = this.nodeEls[node.id];
            if (el) {
                el.classList.remove('agent-html-node--active');
                this.panelEls[node.id]?.classList.remove('agent-context-panel--active');
            }
        }
        if (agentId && AGENTS[agentId]) {
            const el = this.nodeEls[agentId];
            if (el) {
                el.classList.add('agent-html-node--active');
                this.panelEls[agentId]?.classList.add('agent-context-panel--active');
            }
        }
        this.activeAgent = agentId;
    }

    /** Update floating context panel for an agent */
    updateContextPanel(agentId, ctx) {
        const panel = this.panelEls[agentId];
        if (!panel) return;
        const sections = [];

        // ── Skills: show active names as clickable tags ──
        const available = this.availableSkills[agentId] || [];
        const activeNames = (ctx.skills || []);
        if (available.length > 0 || activeNames.length > 0) {
            const totalCount = available.length || activeNames.length;
            const loadedCount = activeNames.length;
            // Show loaded skill names as tags
            if (loadedCount > 0) {
                const tags = activeNames.map(s => `<span class="agent-context-panel__tag agent-context-panel__tag--loaded">${escapeHtml(s)}</span>`).join('');
                sections.push(`<div class="agent-context-panel__section agent-context-panel__tag--clickable" data-open-drawer="${agentId}" data-drawer-section="skills"><span class="agent-context-panel__icon">🎯</span><div class="agent-context-panel__items">${tags}</div></div>`);
            } else {
                sections.push(`<div class="agent-context-panel__section"><span class="agent-context-panel__icon">🎯</span><span class="agent-context-panel__tag agent-context-panel__tag--clickable" data-open-drawer="${agentId}" data-drawer-section="skills">${totalCount} skills</span></div>`);
            }
        }
        // ── MCPs ──
        if (ctx.mcps && ctx.mcps.length > 0) {
            const tags = ctx.mcps.map(s => `<span class="agent-context-panel__tag agent-context-panel__tag--mcp">${escapeHtml(s)}</span>`).join('');
            sections.push(`<div class="agent-context-panel__section agent-context-panel__tag--clickable" data-open-drawer="${agentId}" data-drawer-section="mcps"><span class="agent-context-panel__icon">🔌</span><div class="agent-context-panel__items">${tags}</div></div>`);
        }
        // ── RAG ──
        if (ctx.ragChunks > 0) {
            sections.push(`<div class="agent-context-panel__section"><span class="agent-context-panel__icon">📄</span><span class="agent-context-panel__tag agent-context-panel__tag--rag agent-context-panel__tag--clickable" data-open-drawer="${agentId}" data-drawer-section="rag">${ctx.ragChunks} RAG chunks</span></div>`);
        }
        // ── Memory: count-only badge ──
        const memCount = (ctx.memoryEvents && ctx.memoryEvents.length) || ctx.memoryResults || 0;
        if (memCount > 0) {
            sections.push(`<div class="agent-context-panel__section"><span class="agent-context-panel__icon">🧠</span><span class="agent-context-panel__tag agent-context-panel__tag--memory agent-context-panel__tag--clickable" data-open-drawer="${agentId}" data-drawer-section="mem-working">${memCount} memories</span></div>`);
        }

        panel.innerHTML = sections.length > 0 ? sections.join('') : '<div style="color:var(--text-muted);font-size:9px;">No context loaded</div>';

        // ── Click handlers: open drawer to relevant section ──
        panel.querySelectorAll('[data-open-drawer]').forEach(el => {
            el.addEventListener('click', (e) => {
                e.stopPropagation();
                const aid = el.dataset.openDrawer;
                const section = el.dataset.drawerSection;
                if (this.canvasDrawer) {
                    const node = this.nodeLayout.find(n => n.id === aid);
                    if (node) {
                        this.canvasDrawer.openToSection(aid, { color: node.color, label: node.label }, section);
                    }
                }
            });
        });
    }

    /** Render a compact human-readable summary for a memory event */
    _renderMemoryDetail(mev) {
        const d = mev.data || {};
        let html = '<div class="memory-explorer__item-summary">';

        if (mev.type === 'memory:working_loaded') {
            const snap = d.snapshot || {};
            const goal = snap.currentGoal || d.taskId || '—';
            const tokens = d.tokenEstimate || snap.currentTokenEstimate || 0;
            const budget = d.tokenBudget || snap.maxTokenBudget || 0;
            const items = d.itemCount || (snap.ragResults?.length) || 0;
            // Count sources
            const ragResults = snap.ragResults || [];
            const epCount = ragResults.filter(r => r.source === 'episodic').length;
            const semCount = ragResults.filter(r => r.source?.startsWith('semantic')).length;
            const ragCount = ragResults.filter(r => r.source?.startsWith('rag')).length;

            html += `<div class="mem-summary__row"><span class="mem-summary__key">Goal</span><span class="mem-summary__val">${escapeHtml(goal.slice(0, 120))}</span></div>`;
            html += `<div class="mem-summary__row"><span class="mem-summary__key">Items</span><span class="mem-summary__val">${items} loaded</span></div>`;
            html += `<div class="mem-summary__row"><span class="mem-summary__key">Tokens</span><span class="mem-summary__val">${tokens.toLocaleString()} / ${budget.toLocaleString()}</span></div>`;
            if (epCount || semCount || ragCount) {
                html += `<div class="mem-summary__row"><span class="mem-summary__key">Sources</span><span class="mem-summary__val">`;
                const parts = [];
                if (epCount) parts.push(`${epCount} episodic`);
                if (semCount) parts.push(`${semCount} semantic`);
                if (ragCount) parts.push(`${ragCount} RAG`);
                html += parts.join(' · ');
                html += `</span></div>`;
            }
        } else if (mev.type === 'memory:semantic_query') {
            html += `<div class="mem-summary__row"><span class="mem-summary__key">Namespace</span><span class="mem-summary__val">${escapeHtml(d.namespace || '—')}</span></div>`;
            html += `<div class="mem-summary__row"><span class="mem-summary__key">Query</span><span class="mem-summary__val">${escapeHtml((d.querySummary || '—').slice(0, 100))}</span></div>`;
            html += `<div class="mem-summary__row"><span class="mem-summary__key">Results</span><span class="mem-summary__val">${d.resultCount || 0} of ${d.topK || '?'} requested</span></div>`;
            if (d.topScore != null) {
                html += `<div class="mem-summary__row"><span class="mem-summary__key">Top score</span><span class="mem-summary__val">${d.topScore.toFixed(3)}</span></div>`;
            }
            if (d.latencyMs != null) {
                html += `<div class="mem-summary__row"><span class="mem-summary__key">Latency</span><span class="mem-summary__val">${d.latencyMs}ms</span></div>`;
            }
        } else if (mev.type === 'memory:episode_written') {
            html += `<div class="mem-summary__row"><span class="mem-summary__key">Task</span><span class="mem-summary__val">${escapeHtml((d.taskDescription || d.taskId || '—').slice(0, 120))}</span></div>`;
            html += `<div class="mem-summary__row"><span class="mem-summary__key">Outcome</span><span class="mem-summary__val">${escapeHtml((d.outcome || '—').slice(0, 120))}</span></div>`;
            if (d.toolCalls != null) {
                html += `<div class="mem-summary__row"><span class="mem-summary__key">Tools</span><span class="mem-summary__val">${d.toolCalls} calls</span></div>`;
            }
        } else {
            // Generic compact view — show only top-level keys, skip large nested objects
            const compact = {};
            for (const [k, v] of Object.entries(d)) {
                if (typeof v === 'object' && v !== null) {
                    compact[k] = Array.isArray(v) ? `[${v.length} items]` : '{…}';
                } else {
                    compact[k] = v;
                }
            }
            html += `<pre class="memory-explorer__item-json">${escapeHtml(JSON.stringify(compact, null, 2))}</pre>`;
        }

        html += '</div>';
        return html;
    }

    async _fetchAvailableSkills() {
        const agentTypes = ['conversation', 'ideation', 'planning', 'execution', 'reviewer'];
        for (const agentType of agentTypes) {
            try {
                const res = await fetch(`${API_BASE}/api/node/${agentType}/skills`);
                if (res.ok) {
                    const data = await res.json();
                    const loaded = data.loaded || [];
                    const available = data.available || [];
                    // Store all skills (loaded + available) for the panel
                    this.availableSkills[agentType] = [...loaded, ...available].map(s => ({
                        id: s.id,
                        name: s.name,
                        description: s.description,
                        category: s.category || 'builtin',
                    }));
                    // Populate agentContext with loaded skill names for canvas display
                    if (window.__baseclaw?.inspector?.agentContext?.[agentType]) {
                        window.__baseclaw.inspector.agentContext[agentType].skills = loaded.map(s => s.name);
                        this.updateContextPanel(agentType, window.__baseclaw.inspector.agentContext[agentType]);
                    }
                }
            } catch {
                // Non-critical
            }
        }
    }

    addRouteEntry(agent, info, payload = null) {
        const color = AGENTS[agent]?.color || '#64748b';
        const label = AGENTS[agent]?.label || agent;
        const entry = document.createElement('div');
        entry.className = 'route-log__entry' + (payload ? ' route-log__entry--has-data' : '');
        entry.innerHTML = `
            <div class="route-log__entry-dot" style="background:${color}"></div>
            <span>${label}${info ? ' — ' + escapeHtml(info) : ''}</span>
            <span class="route-log__entry-time">${now()}</span>
        `;
        if (payload) {
            entry._inspectorData = { node: agent, label, color, info, timestamp: now(), payload };
            entry.addEventListener('click', () => {
                if (window.__nodeInspector) window.__nodeInspector.open(entry._inspectorData);
            });
        }
        this.routeLogEntries.prepend(entry);
        while (this.routeLogEntries.children.length > 30) {
            this.routeLogEntries.removeChild(this.routeLogEntries.lastChild);
        }
    }
}

// ═══════════════════════════════════════════════════════════
// Chat Manager
// ═══════════════════════════════════════════════════════════
class ChatManager {
    constructor(flowViz) {
        this.messagesEl = $('#chat-messages');
        this.inputEl = $('#chat-input');
        this.sendBtn = $('#btn-send');
        this.queueBannerEl = $('#chat-queue-banner');
        this.queueCountEl = $('#chat-queue-count');
        this.queuePreviewEl = $('#chat-queue-preview');
        this.clearQueueBtn = $('#btn-clear-queued');
        this.emptyState = $('#empty-state');
        this.flowViz = flowViz;
        this.isProcessing = false;
        this.pendingFiles = [];
        this._activeThinkingContainer = null;
        this._thinkingTimer = null;
        this._lastSpecialist = null;
        this._activeThinkingStepData = [];
        this._activeRequestController = null;
        this._activeRequestId = null;
        this._nextRequestId = 0;
        this._queuedTurns = [];
        this._queueDrainScheduled = false;

        this.inputEl.addEventListener('keydown', (e) => {
            if (e.key === 'Enter' && !e.shiftKey) {
                e.preventDefault();
                this.send();
            }
        });

        // Auto-resize textarea
        this.inputEl.addEventListener('input', () => {
            this.inputEl.style.height = 'auto';
            this.inputEl.style.height = Math.min(this.inputEl.scrollHeight, 120) + 'px';
            this._refreshComposerState();
        });

        this.sendBtn.addEventListener('click', () => this.send());
        this.clearQueueBtn?.addEventListener('click', () => this.clearQueuedTurns());

        // Listen for RAG pipeline completion events (fired by InspectorManager via SSE)
        this._ragLoadingEl = null;
        this._ragTimerInterval = null;
        document.addEventListener('rag-pipeline-complete', (e) => {
            this._resolveRAGLoading(e.detail);
        });

        this._refreshComposerState();
    }

    hideEmptyState() {
        if (this.emptyState) {
            this.emptyState.style.display = 'none';
        }
    }

    addMessage(type, content, opts = {}) {
        this.hideEmptyState();

        const msg = document.createElement('div');
        msg.className = `message message--${type}`;
        if (opts.traceContainer) {
            msg.classList.add('message--with-trace');
        }

        let avatarContent = '';
        if (type === 'user') {
            avatarContent = '👤';
        } else if (type === 'ai') {
            const agent = opts.agent || 'conversation';
            avatarContent = AGENTS[agent]?.emoji || '🤖';
        }

        let metaHtml = '';
        if (type === 'ai' && opts.agent) {
            const agentClass = `agent-${opts.agent}`;
            const agentLabel = AGENTS[opts.agent]?.label || opts.agent;
            metaHtml += `<span class="message__agent-badge ${agentClass}">${agentLabel}</span>`;
        }
        if (opts.durationMs) {
            metaHtml += `<span>${opts.durationMs}ms</span>`;
        }

        let extraHtml = '';

        // Audio player
        if (opts.audioBase64 && opts.audioFormat) {
            const mimeMap = { mp3: 'audio/mpeg', wav: 'audio/wav', webm: 'audio/webm', ogg: 'audio/ogg' };
            const mime = mimeMap[opts.audioFormat] || 'audio/mpeg';
            extraHtml += `
                <div class="message__audio-player">
                    <audio controls src="data:${mime};base64,${opts.audioBase64}"></audio>
                </div>
            `;
        }

        // File attachment display
        if (opts.attachments && opts.attachments.length > 0) {
            for (const file of opts.attachments) {
                extraHtml += `
                    <div class="message__attachment">
                        <span class="message__attachment-icon">📄</span>
                        <span>${escapeHtml(file.name)} (${formatFileSize(file.size)})</span>
                    </div>
                `;
            }
        }

        if (type === 'system') {
            msg.innerHTML = `
                <div class="message__body">
                    <div class="message__content">${escapeHtml(content)}</div>
                </div>
            `;
        } else {
            msg.innerHTML = `
                <div class="message__avatar">${avatarContent}</div>
                <div class="message__body">
                    <div class="message__content">${formatMarkdown(content)}</div>
                    ${extraHtml}
                    ${metaHtml ? `<div class="message__meta">${metaHtml}</div>` : ''}
                </div>
            `;
        }

        if (opts.traceContainer) {
            const bodyEl = msg.querySelector('.message__body');
            if (bodyEl) {
                bodyEl.classList.add('message__body--with-trace');
                opts.traceContainer.classList.add('thinking-steps--embedded');
                bodyEl.prepend(opts.traceContainer);
            }
        }

        this.messagesEl.appendChild(msg);
        this.scrollToBottom();
        return msg;
    }

    addTypingIndicator() {
        this.hideEmptyState();
        // Safety: if a previous thinking container is still active, finalize it.
        if (this._activeThinkingContainer) {
            this.collapseThinkingSteps();
        }
        if (this._thinkingTimer) {
            clearInterval(this._thinkingTimer);
            this._thinkingTimer = null;
        }

        // Create a unique thinking steps container for this message
        this._activeThinkingStepData = [];
        const container = document.createElement('div');
        container.className = 'thinking-steps';
        container.innerHTML = `
            <div class="thinking-steps__header" role="button" tabindex="0" aria-expanded="true">
                <div class="thinking-steps__spinner"></div>
                <span class="thinking-steps__title">Thinking…</span>
                <div class="thinking-steps__controls">
                    <span class="thinking-steps__timer">0s</span>
                    <button class="thinking-steps__stop-btn" type="button">Stop</button>
                </div>
            </div>
            <div class="thinking-steps__body"></div>
        `;
        this.messagesEl.appendChild(container);
        this._bindThinkingContainerToggle(container);
        const stopBtn = container.querySelector('.thinking-steps__stop-btn');
        stopBtn?.addEventListener('click', (event) => {
            event.preventDefault();
            event.stopPropagation();
            this.stopActiveTurn();
        });
        this._setThinkingContainerExpanded(container, true);
        this.scrollToBottom();

        // Track active container (instance, not ID)
        this._activeThinkingContainer = container;

        // Start timer
        const startTime = Date.now();
        this._thinkingTimer = setInterval(() => {
            const el = container.querySelector('.thinking-steps__timer');
            if (el) el.textContent = `${((Date.now() - startTime) / 1000).toFixed(1)}s`;
        }, 100);
    }

    addThinkingStep(data) {
        if (!this._activeThinkingContainer) {
            this.addTypingIndicator();
        }

        const container = this._activeThinkingContainer;
        if (!container) return;

        const body = container.querySelector('.thinking-steps__body');
        if (!body) return;

        const agent = data.agent || data.node || 'unknown';
        const agentInfo = AGENTS[agent] || { emoji: '⚙️', label: agent, color: '#666' };
        const description = data.description || `Processing in ${agent}`;

        // Build detail chips
        const chips = [];
        if (data.skills > 0) chips.push(`<span class="thinking-step__chip thinking-step__chip--skills">🧩 ${data.skills} skills</span>`);
        if (data.memories > 0) chips.push(`<span class="thinking-step__chip thinking-step__chip--memory">🧠 ${data.memories} memories</span>`);
        if (data.ragChunks > 0) chips.push(`<span class="thinking-step__chip thinking-step__chip--rag">📄 ${data.ragChunks} RAG chunks</span>`);

        // Build review info if present
        let reviewHtml = '';
        const payload = data.payload || {};
        if (payload.reviewerGateState?.active) {
            const rs = payload.reviewerGateState;
            reviewHtml = `<div class="thinking-step__review">Review round ${(rs.revisionCount || 0) + 1}</div>`;
        }

        // Extract agent output text from payload messages
        let outputText = '';
        if (payload.messages && Array.isArray(payload.messages)) {
            for (const msg of payload.messages) {
                const content = msg.content || '';
                if (content && !content.startsWith('[Reviewer]')) {
                    outputText = content;
                }
            }
        }

        const detailHtml = this._buildThinkingStepDetailHtml(data, outputText);
        this._activeThinkingStepData.push({
            agent,
            node: data.node,
            timestamp: data.timestamp,
            description,
            skills: data.skills || 0,
            memories: data.memories || 0,
            ragChunks: data.ragChunks || 0,
            model: data.model || null,
            payload,
        });

        // Build expandable detail section
        const hasDetails = detailHtml.length > 0;
        const outputHtml = hasDetails
            ? `<div class="thinking-step__output" style="display:none;">
                <div class="thinking-step__output-content">${detailHtml}</div>
               </div>`
            : '';

        const step = document.createElement('div');
        step.className = 'thinking-step' + (hasDetails ? ' thinking-step--expandable' : '');
        step.style.borderLeftColor = agentInfo.color;
        step.innerHTML = `
            <div class="thinking-step__header">
                <span class="thinking-step__agent" style="color: ${agentInfo.color}">${agentInfo.emoji} ${agentInfo.label}</span>
                ${hasDetails ? '<span class="thinking-step__toggle">▸</span>' : ''}
                <span class="thinking-step__time">${(data.timestamp / 1000).toFixed(1)}s</span>
            </div>
            <div class="thinking-step__description">${escapeHtml(description)}</div>
            ${chips.length > 0 ? `<div class="thinking-step__chips">${chips.join('')}</div>` : ''}
            ${reviewHtml}
            ${outputHtml}
        `;

        // Make step clickable to expand/collapse output
        if (hasDetails) {
            const headerEl = step.querySelector('.thinking-step__header');
            const outputEl = step.querySelector('.thinking-step__output');
            const toggleEl = step.querySelector('.thinking-step__toggle');
            headerEl.style.cursor = 'pointer';
            headerEl.addEventListener('click', (e) => {
                e.stopPropagation();
                const isHidden = outputEl.style.display === 'none';
                outputEl.style.display = isHidden ? 'block' : 'none';
                toggleEl.textContent = isHidden ? '▾' : '▸';
                step.classList.toggle('thinking-step--expanded', isHidden);
            });
        }

        body.appendChild(step);
        this._setThinkingContainerExpanded(container, true);

        // Update header title to show current agent activity
        const title = container.querySelector('.thinking-steps__title');
        if (title) title.textContent = `${agentInfo.emoji} ${agentInfo.label}: ${description}`;

        this.scrollToBottom();
    }

    _bindThinkingContainerToggle(container) {
        const header = container.querySelector('.thinking-steps__header');
        if (!header || header.dataset.bound === 'true') return;

        const toggle = (event) => {
            if (event.type === 'keydown' && !['Enter', ' '].includes(event.key)) {
                return;
            }
            event.preventDefault();

            const body = container.querySelector('.thinking-steps__body');
            if (!body || body.children.length === 0) return;

            const isExpanded = container.classList.contains('thinking-steps--expanded');
            this._setThinkingContainerExpanded(container, !isExpanded);
        };

        header.addEventListener('click', toggle);
        header.addEventListener('keydown', toggle);
        header.dataset.bound = 'true';
    }

    _setThinkingContainerExpanded(container, expanded) {
        const body = container.querySelector('.thinking-steps__body');
        const header = container.querySelector('.thinking-steps__header');
        if (!body) return;

        body.classList.toggle('thinking-steps__body--collapsed', !expanded);
        container.classList.toggle('thinking-steps--expanded', expanded);
        header?.setAttribute('aria-expanded', String(expanded));
    }

    _getThinkingSkillDetails(agentId, payload) {
        if (Array.isArray(payload.activeSkillDetails) && payload.activeSkillDetails.length > 0) {
            return payload.activeSkillDetails;
        }

        const activeSkillIds = Array.isArray(payload.activeSkills) ? payload.activeSkills : [];
        const availableSkills = this.flowViz?.availableSkills?.[agentId] || [];
        const availableById = new Map(availableSkills.map((skill) => [skill.id, skill]));

        return activeSkillIds.map((skillId) => {
            const skill = availableById.get(skillId);
            return {
                id: skillId,
                name: skill?.name || skillId,
                description: skill?.description || '',
                category: skill?.category || '',
            };
        });
    }

    _getThinkingMCPDetails(agentId, payload) {
        if (Array.isArray(payload.attachedMCPServerDetails) && payload.attachedMCPServerDetails.length > 0) {
            return payload.attachedMCPServerDetails;
        }

        const explicit = Array.isArray(payload.attachedMCPServers) ? payload.attachedMCPServers : [];
        const fallback = window.__baseclaw?.inspector?.agentContext?.[agentId]?.mcps || [];
        const names = explicit.length > 0 ? explicit : fallback;

        return names.map((server) => {
            if (typeof server === 'string') {
                return { id: server, name: server, description: '', transport: '' };
            }
            return {
                id: server.id || server.name || 'mcp',
                name: server.name || server.id || 'MCP Server',
                description: server.description || '',
                transport: server.transport || '',
            };
        });
    }

    _isRAGSource(source) {
        return String(source || '').startsWith('rag');
    }

    _renderThinkingContextItem(title, meta = '', body = '', badges = []) {
        return `
            <div class="thinking-step__context-item">
                <div class="thinking-step__context-item-title">
                    <span>${escapeHtml(title)}</span>
                    ${meta ? `<span class="thinking-step__context-item-meta">${escapeHtml(meta)}</span>` : ''}
                </div>
                ${badges.length > 0 ? `<div class="thinking-step__context-badges">${badges.map((badge) => `<span class="thinking-step__context-badge">${escapeHtml(badge)}</span>`).join('')}</div>` : ''}
                ${body ? `<div class="thinking-step__context-item-text">${escapeHtml(body)}</div>` : ''}
            </div>
        `;
    }

    _renderThinkingContextGroup(title, count, contentHtml) {
        if (!contentHtml) return '';
        return `
            <details class="thinking-step__context-group">
                <summary class="thinking-step__context-summary">
                    <span>${escapeHtml(title)}</span>
                    <span class="thinking-step__context-count">${count}</span>
                </summary>
                <div class="thinking-step__context-body">${contentHtml}</div>
            </details>
        `;
    }

    _buildThinkingContextGroups(data, payload) {
        const agentId = data.agent || data.node || payload.currentAgent || 'conversation';
        const workingMemory = payload.workingMemory || {};
        const ragResults = Array.isArray(workingMemory.ragResults) ? workingMemory.ragResults : [];

        const skills = this._getThinkingSkillDetails(agentId, payload);
        const mcps = this._getThinkingMCPDetails(agentId, payload);
        const memoryItems = ragResults.filter((item) => !this._isRAGSource(item.source));
        const ragItems = ragResults.filter((item) => this._isRAGSource(item.source));

        const sections = [];

        if (skills.length > 0) {
            sections.push(this._renderThinkingContextGroup(
                '🎯 Skills',
                skills.length,
                skills.map((skill) => this._renderThinkingContextItem(
                    skill.name || skill.id || 'Skill',
                    skill.id && skill.id !== skill.name ? skill.id : '',
                    skill.description || '',
                    skill.category ? [skill.category] : []
                )).join('')
            ));
        }

        if (mcps.length > 0) {
            sections.push(this._renderThinkingContextGroup(
                '🔌 MCPs',
                mcps.length,
                mcps.map((server) => this._renderThinkingContextItem(
                    server.name || server.id || 'MCP Server',
                    server.id && server.id !== server.name ? server.id : '',
                    server.description || '',
                    server.transport ? [server.transport] : []
                )).join('')
            ));
        }

        if (memoryItems.length > 0) {
            sections.push(this._renderThinkingContextGroup(
                '🧠 Memories',
                memoryItems.length,
                memoryItems.map((item) => this._renderThinkingContextItem(
                    item.source === 'episodic' ? 'Episodic memory' : item.source || 'Memory',
                    typeof item.score === 'number' ? `${Math.round(item.score * 100)}% match` : '',
                    item.content || '',
                    item.timestamp ? [new Date(item.timestamp).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })] : []
                )).join('')
            ));
        }

        if (ragItems.length > 0) {
            sections.push(this._renderThinkingContextGroup(
                '📄 RAG',
                ragItems.length,
                ragItems.map((item) => this._renderThinkingContextItem(
                    item.source || 'RAG chunk',
                    typeof item.score === 'number' ? `${Math.round(item.score * 100)}% match` : '',
                    item.content || '',
                    item.timestamp ? [new Date(item.timestamp).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })] : []
                )).join('')
            ));
        }

        return sections.join('');
    }

    _buildThinkingStepDetailHtml(data, outputText) {
        const payload = data.payload || {};
        const modelLabel = [data.model?.provider, data.model?.model].filter(Boolean).join(' / ');
        const metaItems = [];
        const detailSections = [];

        if (modelLabel) metaItems.push(`<div class="thinking-step__detail-item"><strong>Model</strong><span>${escapeHtml(modelLabel)}</span></div>`);
        if (payload.phase) metaItems.push(`<div class="thinking-step__detail-item"><strong>Phase</strong><span>${escapeHtml(payload.phase)}</span></div>`);
        if (payload.currentAgent) metaItems.push(`<div class="thinking-step__detail-item"><strong>Current agent</strong><span>${escapeHtml(payload.currentAgent)}</span></div>`);
        if (payload.lastSpecialistAgent) metaItems.push(`<div class="thinking-step__detail-item"><strong>Last specialist</strong><span>${escapeHtml(payload.lastSpecialistAgent)}</span></div>`);
        if (Array.isArray(payload.activeSkills) && payload.activeSkills.length > 0) {
            metaItems.push(`<div class="thinking-step__detail-item"><strong>Active skills</strong><span>${escapeHtml(payload.activeSkills.join(', '))}</span></div>`);
        }
        if (Array.isArray(payload.messages) && payload.messages.length > 0) {
            metaItems.push(`<div class="thinking-step__detail-item"><strong>Message snapshots</strong><span>${payload.messages.length}</span></div>`);
        }

        if (metaItems.length > 0) {
            detailSections.push(`
                <div class="thinking-step__detail-section">
                    <div class="thinking-step__detail-label">Trace metadata</div>
                    <div class="thinking-step__detail-grid">${metaItems.join('')}</div>
                </div>
            `);
        }

        if (payload.taskContext) {
            detailSections.push(`
                <div class="thinking-step__detail-section">
                    <div class="thinking-step__detail-label">Task context</div>
                    <div class="thinking-step__detail-value">${escapeHtml(payload.taskContext)}</div>
                </div>
            `);
        }

        if (payload.reviewerGateState) {
            const reviewerState = payload.reviewerGateState;
            const reviewerBits = [
                reviewerState.sourceAgent ? `Source: ${reviewerState.sourceAgent}` : '',
                `Revisions: ${reviewerState.revisionCount || 0}`,
                reviewerState.triggerType ? `Trigger: ${reviewerState.triggerType}` : '',
            ].filter(Boolean);

            detailSections.push(`
                <div class="thinking-step__detail-section">
                    <div class="thinking-step__detail-label">Reviewer gate</div>
                    <div class="thinking-step__detail-value">${escapeHtml(reviewerBits.join(' · ') || 'Active')}</div>
                </div>
            `);
        }

        const contextGroups = this._buildThinkingContextGroups(data, payload);
        if (contextGroups) {
            detailSections.push(`
                <div class="thinking-step__detail-section">
                    <div class="thinking-step__detail-label">Loaded context</div>
                    <div class="thinking-step__context-groups">${contextGroups}</div>
                </div>
            `);
        }

        if (outputText) {
            detailSections.push(`
                <div class="thinking-step__detail-section">
                    <div class="thinking-step__detail-label">Agent output</div>
                    <div class="thinking-step__detail-markdown">${this._renderMarkdown(outputText)}</div>
                </div>
            `);
        }

        return detailSections.join('');
    }

    /** Simple markdown-to-HTML for agent output (bold, headers, lists, code) */
    _renderMarkdown(text) {
        if (!text) return '';
        return escapeHtml(text)
            .replace(/^### (.+)$/gm, '<h4 style="margin:6px 0 2px;font-size:11px;color:var(--text-primary);">$1</h4>')
            .replace(/^## (.+)$/gm, '<h3 style="margin:8px 0 3px;font-size:12px;color:var(--text-primary);">$1</h3>')
            .replace(/^# (.+)$/gm, '<h3 style="margin:8px 0 3px;font-size:13px;color:var(--text-primary);">$1</h3>')
            .replace(/\*\*(.+?)\*\*/g, '<strong>$1</strong>')
            .replace(/`([^`]+)`/g, '<code style="background:rgba(255,255,255,0.06);padding:1px 4px;border-radius:3px;font-size:10px;">$1</code>')
            .replace(/^- (.+)$/gm, '<div style="padding-left:10px;">• $1</div>')
            .replace(/^\d+\. (.+)$/gm, '<div style="padding-left:10px;">$&</div>')
            .replace(/\n/g, '<br>');
    }

    collapseThinkingSteps(durationMs, { keepExpanded = false } = {}) {
        const container = this._activeThinkingContainer;
        if (!container) return null;

        // Stop timer
        if (this._thinkingTimer) {
            clearInterval(this._thinkingTimer);
            this._thinkingTimer = null;
        }

        // Make it visually complete
        const body = container.querySelector('.thinking-steps__body');
        const spinner = container.querySelector('.thinking-steps__spinner');
        const title = container.querySelector('.thinking-steps__title');
        const timer = container.querySelector('.thinking-steps__timer');
        const stopBtn = container.querySelector('.thinking-steps__stop-btn');
        const wasStopped = keepExpanded === 'stopped';

        // Replace spinner with checkmark (CSS handles via ::after)
        if (spinner) {
            spinner.classList.add(wasStopped ? 'thinking-steps__spinner--stopped' : 'thinking-steps__spinner--done');
        }
        container.classList.add(wasStopped ? 'thinking-steps--stopped' : 'thinking-steps--done');
        stopBtn?.remove();

        // Update title to show completion
        const stepCount = body ? body.querySelectorAll('.thinking-step').length : 0;
        if (title) {
            const duration = durationMs ? `${(durationMs / 1000).toFixed(1)}s` : (timer?.textContent || '');
            title.textContent = wasStopped
                ? `■ Stopped after ${duration} · ${stepCount} step${stepCount !== 1 ? 's' : ''}`
                : `✓ Completed in ${duration} · ${stepCount} step${stepCount !== 1 ? 's' : ''}`;
        }

        // Keep the trace in the DOM, but collapse it into a compact summary by default.
        this._setThinkingContainerExpanded(container, keepExpanded === true && stepCount > 0);

        // Clear reference
        this._activeThinkingContainer = null;
        return container;
    }

    removeTypingIndicator() {
        // Legacy — now handled by collapseThinkingSteps
        const el = document.getElementById('typing-indicator');
        if (el) el.remove();
    }

    scrollToBottom() {
        requestAnimationFrame(() => {
            this.messagesEl.scrollTop = this.messagesEl.scrollHeight;
        });
    }

    _getDraftSnapshot() {
        return {
            text: this.inputEl.value.trim(),
            attachments: [...this.pendingFiles],
        };
    }

    _formatQueuedTurnPreview(turn) {
        const text = truncateText(turn?.text || '', 80);
        const attachmentCount = Array.isArray(turn?.attachments) ? turn.attachments.length : 0;

        if (text && attachmentCount > 0) {
            return `${text} · ${attachmentCount} file${attachmentCount === 1 ? '' : 's'}`;
        }
        if (text) return text;
        if (attachmentCount > 0) {
            return `${attachmentCount} queued file${attachmentCount === 1 ? '' : 's'}`;
        }
        return 'Queued message';
    }

    _setSendButtonMode(mode) {
        this.sendBtn.classList.toggle('btn-send--stop', mode === 'stop');
        this.sendBtn.classList.toggle('btn-send--queue', mode === 'queue');

        if (mode === 'stop') {
            this.sendBtn.textContent = '■';
            this.sendBtn.dataset.tooltip = 'Stop current response';
            this.sendBtn.setAttribute('aria-label', 'Stop current response');
            return;
        }

        if (mode === 'queue') {
            this.sendBtn.textContent = '⤴';
            this.sendBtn.dataset.tooltip = 'Queue message';
            this.sendBtn.setAttribute('aria-label', 'Queue message');
            return;
        }

        this.sendBtn.textContent = '➤';
        this.sendBtn.dataset.tooltip = 'Send';
        this.sendBtn.setAttribute('aria-label', 'Send');
    }

    _renderQueueBanner() {
        if (!this.queueBannerEl || !this.queueCountEl || !this.queuePreviewEl) return;

        const count = this._queuedTurns.length;
        if (count === 0) {
            this.queueBannerEl.hidden = true;
            this.queueCountEl.textContent = '0 queued messages';
            this.queuePreviewEl.textContent = '';
            return;
        }

        this.queueCountEl.textContent = `${count} queued message${count === 1 ? '' : 's'}`;
        this.queuePreviewEl.textContent = this._formatQueuedTurnPreview(this._queuedTurns[0]);
        this.queueBannerEl.hidden = false;
    }

    _refreshComposerState() {
        const draft = this._getDraftSnapshot();
        const hasDraft = Boolean(draft.text) || draft.attachments.length > 0;

        if (this.isProcessing) {
            this._setSendButtonMode(hasDraft ? 'queue' : 'stop');
        } else {
            this._setSendButtonMode('send');
        }

        this._renderQueueBanner();
    }

    _clearComposerDraft() {
        this.inputEl.value = '';
        this.inputEl.style.height = 'auto';
        this.clearFiles();
        this._refreshComposerState();
    }

    queueChatTurn({ text, attachments = [] }) {
        const nextTurn = {
            text: String(text || '').trim(),
            attachments: [...attachments],
        };
        if (!nextTurn.text && nextTurn.attachments.length === 0) return false;

        const wasEmpty = this._queuedTurns.length === 0;
        this._queuedTurns.push(nextTurn);
        this._refreshComposerState();

        if (wasEmpty) {
            this.addMessage('system', 'Queued your next message. It will send as soon as the current response finishes or is stopped.');
        }

        return true;
    }

    clearQueuedTurns() {
        const removed = this._queuedTurns.length;
        if (removed === 0) return;

        this._queuedTurns = [];
        this._refreshComposerState();
        this.addMessage('system', `Cleared ${removed} queued message${removed === 1 ? '' : 's'}.`);
    }

    _scheduleQueuedTurnDrain() {
        if (this.isProcessing || this._queuedTurns.length === 0 || this._queueDrainScheduled) return;

        this._queueDrainScheduled = true;
        queueMicrotask(async () => {
            this._queueDrainScheduled = false;
            if (this.isProcessing || this._queuedTurns.length === 0) return;

            const nextTurn = this._queuedTurns.shift();
            this._refreshComposerState();
            if (!nextTurn) return;

            await this._submitChatTurn({
                text: nextTurn.text,
                attachments: nextTurn.attachments,
                echoUser: true,
            });
        });
    }

    stopActiveTurn() {
        if (!this.isProcessing) return false;

        const controller = this._activeRequestController;
        this._activeRequestController = null;
        this._activeRequestId = null;
        this.isProcessing = false;

        if (controller && !controller.signal.aborted) {
            controller.abort();
        }

        this.collapseThinkingSteps(undefined, { keepExpanded: 'stopped' });
        this.removeTypingIndicator();
        this._lastSpecialist = null;
        this._activeThinkingStepData = [];
        this.addMessage(
            'system',
            this._queuedTurns.length > 0
                ? 'Stopped the current response. Sending the queued message next.'
                : 'Stopped the current response.'
        );
        this._refreshComposerState();
        this.inputEl.focus();
        this._scheduleQueuedTurnDrain();
        return true;
    }

    async _submitChatTurn({ text, attachments = [], echoUser = true }) {
        if (!text && attachments.length === 0) return false;
        if (this.isProcessing) return false;

        const requestId = ++this._nextRequestId;
        const controller = new AbortController();
        this._activeRequestController = controller;
        this._activeRequestId = requestId;
        this.isProcessing = true;
        this._refreshComposerState();

        if (echoUser) {
            this.addMessage('user', text || '(Voice/File message)', { attachments });
        }

        for (const file of attachments) {
            this.uploadFile(file);
        }

        if (text) {
            this.addTypingIndicator();
            this.flowViz.highlightAgent('conversation');
            this.flowViz.addRouteEntry('conversation', 'Processing request');

            try {
                const res = await fetch(`${API_BASE}/chat`, {
                    method: 'POST',
                    headers: {
                        'Content-Type': 'application/json',
                        'Accept': 'text/event-stream',
                    },
                    signal: controller.signal,
                    body: JSON.stringify({ message: text }),
                });

                if (!res.ok) {
                    this.collapseThinkingSteps();
                    this.removeTypingIndicator();
                    const err = await res.json().catch(() => ({}));
                    this.addMessage('system', `Error: ${err.error || res.statusText}`);
                    if (this._activeRequestId === requestId) {
                        this._activeRequestId = null;
                        this._activeRequestController = null;
                        this.isProcessing = false;
                    }
                    this._refreshComposerState();
                    return false;
                }

                const reader = res.body.getReader();
                const decoder = new TextDecoder();
                let buffer = '';
                let sawTerminalEvent = false;
                const processSSEBlock = (block) => {
                    if (!block || !block.trim()) return;

                    const lines = block.split(/\r?\n/);
                    let eventName = null;
                    const dataLines = [];

                    for (const rawLine of lines) {
                        const line = rawLine.trimEnd();
                        if (!line || line.startsWith(':')) continue;
                        if (line.startsWith('event:')) {
                            eventName = line.slice(6).trim();
                            continue;
                        }
                        if (line.startsWith('data:')) {
                            dataLines.push(line.slice(5).trimStart());
                        }
                    }

                    if (!eventName || dataLines.length === 0) return;

                    try {
                        if (eventName === 'done' || eventName === 'error') {
                            sawTerminalEvent = true;
                        }
                        const data = JSON.parse(dataLines.join('\n'));
                        this.handleSSEEvent(eventName, data, requestId);
                    } catch (err) {
                        console.warn('[SSE] Failed to parse event payload:', err);
                    }
                };

                while (true) {
                    const { done, value } = await reader.read();
                    if (done) break;

                    buffer += decoder.decode(value, { stream: true });
                    const blocks = buffer.split(/\r?\n\r?\n/);
                    buffer = blocks.pop() ?? '';
                    for (const block of blocks) {
                        processSSEBlock(block);
                    }
                }

                if (buffer.trim().length > 0) {
                    processSSEBlock(buffer);
                }

                if (this._activeRequestId === requestId && !controller.signal.aborted && !sawTerminalEvent) {
                    this.collapseThinkingSteps();
                    this.removeTypingIndicator();
                    this._lastSpecialist = null;
                    this._activeThinkingStepData = [];
                    this.addMessage('system', 'Stream ended before a final response arrived.');
                } else if (this._activeRequestId === requestId && this._activeThinkingContainer) {
                    this.collapseThinkingSteps();
                }
            } catch (err) {
                if (!controller.signal.aborted) {
                    this.collapseThinkingSteps();
                    this.removeTypingIndicator();
                    this.addMessage('system', `Network error: ${err.message}`);
                }
            }
        }

        if (this._activeRequestId === requestId) {
            this._activeRequestId = null;
            this._activeRequestController = null;
            this.isProcessing = false;
        }
        this._refreshComposerState();
        this.inputEl.focus();
        this._scheduleQueuedTurnDrain();
        return true;
    }

    async sendProgrammatic(text) {
        const normalized = String(text || '').trim();
        if (this.isProcessing) {
            return this.queueChatTurn({
                text: normalized,
                attachments: [],
            });
        }

        return this._submitChatTurn({
            text: normalized,
            attachments: [],
            echoUser: true,
        });
    }

    _settleActiveRequest(requestId, { abort = false } = {}) {
        if (requestId === null || this._activeRequestId !== requestId) return;

        const controller = this._activeRequestController;
        this._activeRequestId = null;
        this._activeRequestController = null;
        this.isProcessing = false;

        if (abort && controller && !controller.signal.aborted) {
            controller.abort();
        }

        this._refreshComposerState();
        this._scheduleQueuedTurnDrain();
    }

    _isHITLResponse(response) {
        const lower = String(response || '').toLowerCase();
        return lower.includes('human review has been requested') ||
            lower.includes('human input required') ||
            lower.includes('escalated to human review');
    }

    _maybeLaunchCanvasWidget(agent, response, traceSteps, widgetPayload = null) {
        const widgetManager = window.__widgetManager;
        if (!widgetManager) return { launched: false, suppressChat: false };

        if (agent === 'reviewer' && this._isHITLResponse(response)) {
            window.__baseclaw?.hitlPanel?.poll?.();
            return {
                launched: true,
                suppressChat: true,
                type: 'reviewer-auth',
                cueMessage: 'Opened the human review widget in the canvas.',
            };
        }

        if (agent === 'ideation') {
            const questionData = normalizeCanvasWidgetPayload(widgetPayload) || parseQuestionWidgetData(response);
            if (questionData) {
                let widgetId = null;
                widgetId = widgetManager.pushWidget('ideation-question', questionData, async (answers) => {
                    if (widgetId) {
                        widgetManager.removeWidget(widgetId);
                    }
                    const followUp = buildQuestionAnswerMessage(questionData.questions, answers);
                    await this.sendProgrammatic(followUp);
                }, { key: 'ideation-current' });
                return {
                    launched: true,
                    suppressChat: true,
                    type: 'ideation-question',
                    cueMessage: 'Opened ideation questions in the canvas.',
                };
            }
            return { launched: false, suppressChat: false };
        }

        if (agent === 'planning') {
            const planData = parsePlanWidgetData(response);
            if (planData) {
                widgetManager.pushWidget('planning-tracker', planData, null, { key: 'planning-current' });
                return {
                    launched: true,
                    suppressChat: true,
                    type: 'planning-tracker',
                    cueMessage: 'Opened the planning widget in the canvas.',
                };
            }
            return { launched: false, suppressChat: false };
        }

        if (agent === 'reviewer') {
            const walkthroughData = buildWalkthroughWidgetData(response, traceSteps);
            if (walkthroughData) {
                widgetManager.pushWidget('reviewer-walkthrough', walkthroughData);
                return {
                    launched: true,
                    suppressChat: true,
                    type: 'reviewer-walkthrough',
                    cueMessage: 'Opened the review walkthrough in the canvas.',
                };
            }
        }

        return { launched: false, suppressChat: false };
    }

    async send() {
        const text = this.inputEl.value.trim();
        const attachments = [...this.pendingFiles];

        if (this.isProcessing) {
            if (text || attachments.length > 0) {
                const queued = this.queueChatTurn({ text, attachments });
                if (queued) {
                    this._clearComposerDraft();
                }
            } else {
                this.stopActiveTurn();
            }
            return;
        }

        if (!text && attachments.length === 0) return;

        this._clearComposerDraft();
        const submitted = await this._submitChatTurn({
            text,
            attachments,
            echoUser: true,
        });

        if (!submitted) {
            this.inputEl.value = text;
            this.pendingFiles = [...attachments];
            this.renderFilePreview();
            this.inputEl.style.height = 'auto';
            this.inputEl.style.height = Math.min(this.inputEl.scrollHeight, 120) + 'px';
        }
    }

    handleSSEEvent(event, data, requestId = null) {
        if (requestId !== null && this._activeRequestId !== requestId) {
            return;
        }

        if (event === 'node_start') {
            // Real-time node transition — add thinking step + update canvas
            const agent = data.agent || data.node;
            this.flowViz.highlightAgent(agent);
            this.flowViz.addRouteEntry(agent, `Active (${data.timestamp}ms)`, data.payload || null);

            // Track the real specialist (not reviewer)
            if (agent && agent !== 'conversation' && agent !== 'reviewer') {
                this._lastSpecialist = agent;
            }

            // Add step to thinking UI
            this.addThinkingStep(data);
        } else if (event === 'done') {
            // Finalize thinking steps and keep them attached to the final response.
            const traceSteps = [...this._activeThinkingStepData];
            const traceContainer = this.collapseThinkingSteps(data.durationMs);
            this.removeTypingIndicator();
            this._activeThinkingStepData = [];

            // Use tracked specialist, fall back to server's agent
            const agent = this._lastSpecialist || data.agent || 'conversation';
            this._lastSpecialist = null;

            this.flowViz.highlightAgent(agent);
            this.flowViz.addRouteEntry(agent, `Responded in ${data.durationMs}ms`);

            const widgetLaunch = this._maybeLaunchCanvasWidget(agent, data.response, traceSteps, data.widget || null);

            if (!widgetLaunch?.suppressChat) {
                this.addMessage('ai', data.response, {
                    agent,
                    durationMs: data.durationMs,
                    traceContainer,
                });
            } else if (widgetLaunch?.launched) {
                const cueMessage = widgetLaunch?.cueMessage || 'Opened a widget in the canvas.';
                window.openCanvasPanel?.();
                this.addMessage('system', cueMessage, {
                    traceContainer,
                });
            }

            window.__baseclaw?.hitlPanel?.poll?.();
            this._settleActiveRequest(requestId, { abort: true });
        } else if (event === 'error') {
            this.collapseThinkingSteps();
            this.removeTypingIndicator();
            this._lastSpecialist = null;
            this._activeThinkingStepData = [];
            this.addMessage('system', `Error: ${data.error}`);
            this._settleActiveRequest(requestId, { abort: true });
        }
    }

    async uploadFile(file) {
        const formData = new FormData();
        formData.append('file', file);
        try {
            const res = await fetch(`${API_BASE}/upload`, { method: 'POST', body: formData });
            const data = await res.json();
            if (data.accepted) {
                this._showRAGLoading(file.name);
            } else {
                this.addMessage('system', `📄 File "${file.name}" upload failed`);
            }
        } catch (err) {
            this.addMessage('system', `📄 File upload failed: ${err.message}`);
        }
    }

    _showRAGLoading(filename) {
        this.hideEmptyState();

        // Remove any existing RAG loading indicator
        this._resolveRAGLoading(null);

        const msg = document.createElement('div');
        msg.className = 'message message--system rag-loading';
        msg.id = 'rag-loading-indicator';

        const startTime = Date.now();
        msg.innerHTML = `
            <div class="rag-loading__content">
                <div class="rag-loading__spinner"></div>
                <div class="rag-loading__text">
                    <div class="rag-loading__title">Processing "${escapeHtml(filename)}"</div>
                    <div class="rag-loading__subtitle">Parsing → Chunking → Embedding → Indexing</div>
                    <div class="rag-loading__timer" id="rag-timer">0s elapsed</div>
                </div>
            </div>
            <div class="rag-loading__progress"><div class="rag-loading__progress-bar"></div></div>
        `;

        this.messagesEl.appendChild(msg);
        this.scrollToBottom();
        this._ragLoadingEl = msg;

        // Update elapsed timer every second
        this._ragTimerInterval = setInterval(() => {
            const timerEl = document.getElementById('rag-timer');
            if (timerEl) {
                const elapsed = Math.round((Date.now() - startTime) / 1000);
                timerEl.textContent = `${elapsed}s elapsed`;
            }
        }, 1000);
    }

    _resolveRAGLoading(detail) {
        if (this._ragTimerInterval) {
            clearInterval(this._ragTimerInterval);
            this._ragTimerInterval = null;
        }

        const loadingEl = this._ragLoadingEl || document.getElementById('rag-loading-indicator');
        if (loadingEl) {
            if (detail) {
                // Replace loading with final status
                loadingEl.classList.remove('rag-loading');
                loadingEl.classList.add('rag-loaded');
                loadingEl.innerHTML = `
                    <div class="message__content">📄 ${escapeHtml(detail)}</div>
                `;
            } else {
                loadingEl.remove();
            }
            this._ragLoadingEl = null;
        } else if (detail) {
            // No loading indicator found — just append the message
            this.addMessage('system', `📄 ${detail}`);
        }
    }

    addFiles(fileList) {
        for (const file of fileList) {
            this.pendingFiles.push(file);
        }
        this.renderFilePreview();
    }

    removeFile(index) {
        this.pendingFiles.splice(index, 1);
        this.renderFilePreview();
    }

    clearFiles() {
        this.pendingFiles = [];
        this.renderFilePreview();
    }

    renderFilePreview() {
        const strip = $('#file-preview-strip');
        strip.innerHTML = '';
        if (this.pendingFiles.length > 0) {
            strip.classList.add('has-files');
            this.pendingFiles.forEach((file, idx) => {
                const item = document.createElement('div');
                item.className = 'file-preview-item';
                item.innerHTML = `
                    📄 ${escapeHtml(file.name)} (${formatFileSize(file.size)})
                    <button class="file-preview-item__remove" data-index="${idx}">✕</button>
                `;
                strip.appendChild(item);
            });
            // Bind remove buttons
            strip.querySelectorAll('.file-preview-item__remove').forEach(btn => {
                btn.addEventListener('click', () => {
                    this.removeFile(parseInt(btn.dataset.index));
                });
            });
        } else {
            strip.classList.remove('has-files');
        }

        this._refreshComposerState();
    }
}

// ═══════════════════════════════════════════════════════════
// Voice Recorder
// ═══════════════════════════════════════════════════════════
class VoiceRecorder {
    constructor(chat, flowViz) {
        this.chat = chat;
        this.flowViz = flowViz;
        this.mediaRecorder = null;
        this.audioChunks = [];
        this.isRecording = false;
        this.btn = $('#btn-voice');

        this.btn.addEventListener('click', () => this.toggle());
    }

    async toggle() {
        if (this.isRecording) {
            this.stop();
        } else {
            await this.start();
        }
    }

    async start() {
        try {
            const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
            // Prefer webm for broad compatibility
            const mimeType = MediaRecorder.isTypeSupported('audio/webm;codecs=opus')
                ? 'audio/webm;codecs=opus'
                : 'audio/webm';

            this.mediaRecorder = new MediaRecorder(stream, { mimeType });
            this.audioChunks = [];

            this.mediaRecorder.ondataavailable = (e) => {
                if (e.data.size > 0) this.audioChunks.push(e.data);
            };

            this.mediaRecorder.onstop = () => {
                stream.getTracks().forEach(t => t.stop());
                this.sendAudio();
            };

            this.mediaRecorder.start();
            this.isRecording = true;
            this.btn.classList.add('btn-icon--recording');
            this.btn.dataset.tooltip = 'Stop recording';
        } catch (err) {
            this.chat.addMessage('system', `Microphone access denied: ${err.message}`);
        }
    }

    stop() {
        if (this.mediaRecorder && this.mediaRecorder.state === 'recording') {
            this.mediaRecorder.stop();
        }
        this.isRecording = false;
        this.btn.classList.remove('btn-icon--recording');
        this.btn.dataset.tooltip = 'Record voice message';
    }

    async sendAudio() {
        if (this.audioChunks.length === 0) return;

        const blob = new Blob(this.audioChunks, { type: 'audio/webm' });
        this.chat.addMessage('user', '🎤 Voice message sent…');
        this.chat.addTypingIndicator();
        this.flowViz.highlightAgent('conversation');
        this.flowViz.addRouteEntry('conversation', 'Processing voice input');

        const formData = new FormData();
        formData.append('audio', blob, 'recording.webm');

        try {
            const res = await fetch(`${API_BASE}/voice`, { method: 'POST', body: formData });

            this.chat.removeTypingIndicator();

            if (!res.ok) {
                const err = await res.json().catch(() => ({}));
                this.chat.addMessage('system', `Voice error: ${err.error || res.statusText}`);
                return;
            }

            const data = await res.json();

            // Show transcription
            if (data.transcription) {
                this.chat.addMessage('system', `📝 Transcription: "${data.transcription}"`);
            }

            // Show response
            this.chat.addMessage('ai', data.response, {
                agent: 'conversation',
                durationMs: data.durationMs,
                audioBase64: data.audio?.audio,
                audioFormat: data.audio?.format,
            });

            this.flowViz.addRouteEntry('conversation', `Voice responded in ${data.durationMs}ms`);
        } catch (err) {
            this.chat.removeTypingIndicator();
            this.chat.addMessage('system', `Voice network error: ${err.message}`);
        }
    }
}

// ═══════════════════════════════════════════════════════════
// File Attacher
// ═══════════════════════════════════════════════════════════
class FileAttacher {
    constructor(chat) {
        this.chat = chat;
        this.fileInput = $('#file-input');
        this.attachBtn = $('#btn-attach');
        this.dragOverlay = $('#drag-overlay');

        this.attachBtn.addEventListener('click', () => this.fileInput.click());
        this.fileInput.addEventListener('change', () => {
            if (this.fileInput.files.length > 0) {
                this.chat.addFiles(this.fileInput.files);
                this.fileInput.value = '';
            }
        });

        // Drag and drop
        let dragCounter = 0;
        document.addEventListener('dragenter', (e) => {
            e.preventDefault();
            dragCounter++;
            this.dragOverlay.classList.add('drag-overlay--active');
        });

        document.addEventListener('dragleave', (e) => {
            e.preventDefault();
            dragCounter--;
            if (dragCounter <= 0) {
                dragCounter = 0;
                this.dragOverlay.classList.remove('drag-overlay--active');
            }
        });

        document.addEventListener('dragover', (e) => e.preventDefault());

        document.addEventListener('drop', (e) => {
            e.preventDefault();
            dragCounter = 0;
            this.dragOverlay.classList.remove('drag-overlay--active');
            if (e.dataTransfer.files.length > 0) {
                this.chat.addFiles(e.dataTransfer.files);
            }
        });
    }
}

// ═══════════════════════════════════════════════════════════
// Live Call Manager (WebSocket)
// ═══════════════════════════════════════════════════════════
class LiveCallManager {
    constructor(chat, flowViz) {
        this.chat = chat;
        this.flowViz = flowViz;
        this.ws = null;
        this.mediaRecorder = null;
        this.stream = null;
        this.isActive = false;
        this.isMuted = false;
        this.startTime = 0;
        this.timerInterval = null;
        this.waveformBars = [];

        this.callBtn = $('#btn-call');
        this.overlay = $('#call-overlay');
        this.endBtn = $('#btn-call-end');
        this.muteBtn = $('#btn-call-mute');
        this.statusEl = $('#call-status');
        this.timerEl = $('#call-timer');
        this.avatarEl = $('#call-avatar');
        this.waveformEl = $('#call-waveform');

        this.callBtn.addEventListener('click', () => this.startCall());
        this.endBtn.addEventListener('click', () => this.endCall());
        this.muteBtn.addEventListener('click', () => this.toggleMute());

        // Populate waveform bars
        for (let i = 0; i < 20; i++) {
            const bar = document.createElement('div');
            bar.className = 'call-card__waveform-bar';
            this.waveformEl.appendChild(bar);
            this.waveformBars.push(bar);
        }
    }

    async startCall() {
        if (this.isActive) return;

        try {
            this.stream = await navigator.mediaDevices.getUserMedia({ audio: true });
        } catch (err) {
            this.chat.addMessage('system', `Microphone access denied: ${err.message}`);
            return;
        }

        this.isActive = true;
        this.overlay.classList.add('call-overlay--active');
        this.callBtn.classList.add('btn-icon--active');
        this.statusEl.textContent = 'Connecting…';
        this.startTime = Date.now();
        this.startTimer();

        // Connect WebSocket
        this.ws = new WebSocket(`${WS_BASE}/ws/voice-call`);
        this.ws.binaryType = 'arraybuffer';

        this.ws.onopen = () => {
            this.statusEl.textContent = 'Connected — speak now';
            this.chat.addMessage('system', '📞 Live call started');
            this.flowViz.addRouteEntry('conversation', 'Live call connected');
            this.startStreaming();
        };

        this.ws.onmessage = (event) => {
            this.handleWSMessage(event);
        };

        this.ws.onerror = () => {
            this.statusEl.textContent = 'Connection error';
        };

        this.ws.onclose = () => {
            if (this.isActive) {
                this.statusEl.textContent = 'Disconnected';
                setTimeout(() => this.endCall(), 1000);
            }
        };
    }

    startStreaming() {
        if (!this.stream) return;

        const mimeType = MediaRecorder.isTypeSupported('audio/webm;codecs=opus')
            ? 'audio/webm;codecs=opus'
            : 'audio/webm';

        this.mediaRecorder = new MediaRecorder(this.stream, { mimeType });

        this.mediaRecorder.ondataavailable = (e) => {
            if (e.data.size > 0 && this.ws && this.ws.readyState === WebSocket.OPEN && !this.isMuted) {
                e.data.arrayBuffer().then(buffer => {
                    this.ws.send(buffer);
                });
            }
        };

        // Send audio chunks every 2 seconds for turn-based processing
        this.mediaRecorder.start(2000);
        this.animateWaveform();
    }

    handleWSMessage(event) {
        if (typeof event.data === 'string') {
            // JSON control message
            try {
                const msg = JSON.parse(event.data);
                if (msg.type === 'transcription') {
                    this.chat.addMessage('system', `📝 You said: "${msg.text}"`);
                } else if (msg.type === 'response') {
                    this.chat.addMessage('ai', msg.text, { agent: msg.agent || 'conversation' });
                    this.flowViz.highlightAgent(msg.agent || 'conversation');
                    this.flowViz.addRouteEntry(msg.agent || 'conversation', 'Live call response');
                } else if (msg.type === 'status') {
                    this.statusEl.textContent = msg.text;
                } else if (msg.type === 'speaking') {
                    this.avatarEl.classList.add('call-card__avatar--speaking');
                    this.statusEl.textContent = 'Agent speaking…';
                } else if (msg.type === 'listening') {
                    this.avatarEl.classList.remove('call-card__avatar--speaking');
                    this.statusEl.textContent = 'Listening…';
                }
            } catch { }
        } else {
            // Binary audio response — play it
            const blob = new Blob([event.data], { type: 'audio/mp3' });
            const url = URL.createObjectURL(blob);
            const audio = new Audio(url);
            audio.onended = () => URL.revokeObjectURL(url);
            audio.play().catch(() => { });
            this.avatarEl.classList.add('call-card__avatar--speaking');
            audio.onended = () => {
                this.avatarEl.classList.remove('call-card__avatar--speaking');
                URL.revokeObjectURL(url);
            };
        }
    }

    toggleMute() {
        this.isMuted = !this.isMuted;
        this.muteBtn.classList.toggle('btn-call-mute--muted', this.isMuted);
        this.muteBtn.innerHTML = this.isMuted ? '🔇' : '🔊';
        this.statusEl.textContent = this.isMuted ? 'Muted' : 'Listening…';
    }

    endCall() {
        this.isActive = false;

        if (this.mediaRecorder && this.mediaRecorder.state !== 'inactive') {
            this.mediaRecorder.stop();
        }
        if (this.stream) {
            this.stream.getTracks().forEach(t => t.stop());
            this.stream = null;
        }
        if (this.ws) {
            this.ws.close();
            this.ws = null;
        }

        this.overlay.classList.remove('call-overlay--active');
        this.callBtn.classList.remove('btn-icon--active');
        this.stopTimer();
        this.isMuted = false;
        this.muteBtn.classList.remove('btn-call-mute--muted');
        this.muteBtn.innerHTML = '🔇';

        this.chat.addMessage('system', `📞 Live call ended (${this.timerEl.textContent})`);
        this.flowViz.addRouteEntry('conversation', 'Live call ended');
    }

    startTimer() {
        this.timerEl.textContent = '00:00';
        this.timerInterval = setInterval(() => {
            this.timerEl.textContent = formatTime(Date.now() - this.startTime);
        }, 1000);
    }

    stopTimer() {
        if (this.timerInterval) {
            clearInterval(this.timerInterval);
            this.timerInterval = null;
        }
    }

    animateWaveform() {
        if (!this.isActive) return;
        for (const bar of this.waveformBars) {
            const height = this.isMuted ? 4 : (Math.random() * 32 + 4);
            bar.style.height = height + 'px';
        }
        requestAnimationFrame(() => {
            setTimeout(() => this.animateWaveform(), 100);
        });
    }
}

// ═══════════════════════════════════════════════════════════
// HITL Panel
// ═══════════════════════════════════════════════════════════
class HITLPanel {
    constructor() {
        this.card = $('#hitl-card');
        this.cardTitle = $('#hitl-card-title');
        this.cardDetail = $('#hitl-card-detail');
        this.form = $('#hitl-respond-form');
        this.input = $('#hitl-input');
        this.respondBtn = $('#btn-hitl-respond');
        this.topDot = $('#status-dot-hitl');
        this.topLabel = $('#status-label-hitl');
        this.lastStatus = null;
        this._activeWidgetRequestId = null;

        this.respondBtn.addEventListener('click', () => this.respond());

        this.startPolling();
    }

    startPolling() {
        this.poll();
        setInterval(() => this.poll(), HITL_POLL_INTERVAL);
    }

    async poll() {
        try {
            const res = await fetch(`${API_BASE}/hitl/status`);
            if (!res.ok) return;
            const data = await res.json();
            this.update(data);
        } catch { }
    }

    update(data) {
        this.lastStatus = data;
        if (data.pending) {
            this.card.classList.add('hitl-status-card--pending');
            this.cardTitle.textContent = '⚠️ HITL Request Pending';
            this.cardDetail.innerHTML = `
                <strong>Reason:</strong> ${escapeHtml(data.request?.reason || 'Unknown')}<br>
                <strong>Created:</strong> ${data.request?.createdAt || '—'}<br>
                <strong>Pause:</strong> ${data.pauseDurationMs ? formatTime(data.pauseDurationMs) : '—'}
                ${data.formatted ? `<br><br>${escapeHtml(data.formatted)}` : ''}
            `;
            this.form.style.display = 'flex';

            this.topDot.className = 'status-dot status-dot--warn status-dot--pulse';
            this.topLabel.textContent = 'HITL: pending';
        } else {
            this.card.classList.remove('hitl-status-card--pending');
            this.cardTitle.textContent = 'HITL Status';
            this.cardDetail.textContent = `State: ${data.state || 'idle'} — No pending requests.`;
            this.form.style.display = 'none';

            this.topDot.className = 'status-dot status-dot--ok';
            this.topLabel.textContent = `HITL: ${data.state || 'idle'}`;
        }

        this.syncCanvasWidget(data);
    }

    syncCanvasWidget(data) {
        const widgetManager = window.__widgetManager;
        if (!widgetManager) return;

        if (!data?.pending) {
            widgetManager.removeWidgetByKey('hitl-current');
            this._activeWidgetRequestId = null;
            return;
        }

        const requestId = data.request?.id || 'pending-hitl';
        const existingWidget = widgetManager.getWidgetByKey('hitl-current');
        if (existingWidget && this._activeWidgetRequestId === requestId) {
            return;
        }

        const options = Array.isArray(data.request?.options) ? data.request.options : [];
        const widgetData = options.length > 0
            ? {
                requestId,
                question: data.request?.reason || 'Human input required',
                options,
            }
            : {
                requestId,
                reason: data.request?.reason || data.formatted || 'Human input required',
            };

        widgetManager.pushWidget('reviewer-auth', widgetData, async (result) => {
            const isArrayResult = Array.isArray(result);
            const selectedOption = isArrayResult ? String(result[0] || '') : result?.action;
            const userInput = isArrayResult
                ? String(result[0] || '')
                : result?.feedback
                    ? String(result.feedback)
                    : selectedOption === 'approve'
                        ? 'Approved'
                        : selectedOption === 'reject'
                            ? 'Rejected'
                            : '';

            if (!userInput) return;

            await this._submitResponse({
                userInput,
                selectedOption,
            });
        }, { key: 'hitl-current' });

        this._activeWidgetRequestId = requestId;
    }

    async respond() {
        const text = this.input.value.trim();
        if (!text) return;

        try {
            await this._submitResponse({ userInput: text });
            this.input.value = '';
            this.poll();
        } catch { }
    }

    async _submitResponse(payload) {
        const res = await fetch(`${API_BASE}/hitl/respond`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify(payload),
        });
        return res.json();
    }
}

// ═══════════════════════════════════════════════════════════
// Health Poller
// ═══════════════════════════════════════════════════════════
class HealthPoller {
    constructor() {
        this.connDot = $('#status-dot-connection');
        this.connLabel = $('#status-label-connection');
        this.skillsLabel = $('#status-label-skills');
        this.mcpLabel = $('#status-label-mcp');
        this.heartbeatLabel = $('#status-label-heartbeat');

        this.systemGrid = $('#health-system');
        this.voiceGrid = $('#health-voice');
        this.heartbeatGrid = $('#health-heartbeat');
        this.hitlGrid = $('#health-hitl');

        this.startPolling();
    }

    startPolling() {
        this.poll();
        setInterval(() => this.poll(), HEALTH_POLL_INTERVAL);
    }

    async poll() {
        try {
            const res = await fetch(`${API_BASE}/health`);
            if (!res.ok) throw new Error(res.statusText);
            const data = await res.json();
            this.update(data);
        } catch (err) {
            this.connDot.className = 'status-dot status-dot--error';
            this.connLabel.textContent = 'Disconnected';
        }
    }

    update(data) {
        // Status bar
        this.connDot.className = 'status-dot status-dot--ok';
        this.connLabel.textContent = 'Connected';
        this.skillsLabel.textContent = `${data.skills ?? '—'} skills`;
        this.mcpLabel.textContent = `${data.mcpServers ?? '—'} MCP`;
        this.heartbeatLabel.textContent = data.heartbeat?.running ? `fires: ${data.heartbeat.fireCount}` : 'stopped';

        // Health panel grids
        this.renderGrid(this.systemGrid, {
            'Status': data.status,
            'Timestamp': new Date(data.timestamp).toLocaleTimeString(),
            'Skills': data.skills,
            'MCP Servers': data.mcpServers,
        });

        this.renderGrid(this.voiceGrid, {
            'STT Provider': data.voice?.sttProvider || '—',
            'TTS Enabled': data.voice?.ttsEnabled ? 'Yes' : 'No',
        });

        this.renderGrid(this.heartbeatGrid, {
            'Running': data.heartbeat?.running ? '✅' : '❌',
            'Fire Count': data.heartbeat?.fireCount ?? '—',
            'Tasks Done': data.heartbeat?.tasksExecuted ?? '—',
            'Last Fire': data.heartbeat?.lastFireTime
                ? new Date(data.heartbeat.lastFireTime).toLocaleTimeString()
                : '—',
        });

        this.renderGrid(this.hitlGrid, {
            'State': data.hitl?.state || 'idle',
            'Pending': data.hitl?.pending ? '⚠️ Yes' : 'No',
        });
    }

    renderGrid(el, data) {
        el.innerHTML = Object.entries(data).map(([k, v]) => `
            <div class="health-card__label">${k}</div>
            <div class="health-card__value">${v}</div>
        `).join('');
    }
}

// ═══════════════════════════════════════════════════════════
// Sidebar Tabs
// ═══════════════════════════════════════════════════════════
// Sidebar tabs removed — unified dashboard layout, no tab switching needed

// ═══════════════════════════════════════════════════════════
// Helpers
// ═══════════════════════════════════════════════════════════
function formatFileSize(bytes) {
    if (bytes < 1024) return bytes + ' B';
    if (bytes < 1024 * 1024) return (bytes / 1024).toFixed(1) + ' KB';
    return (bytes / (1024 * 1024)).toFixed(1) + ' MB';
}

function formatMarkdown(text) {
    // Minimal markdown: code blocks, inline code, bold, italic, links
    let html = escapeHtml(text);

    // Code blocks
    html = html.replace(/```(\w*)\n([\s\S]*?)```/g, '<pre><code>$2</code></pre>');
    // Inline code
    html = html.replace(/`([^`]+)`/g, '<code style="background:rgba(255,255,255,0.08);padding:1px 4px;border-radius:3px;font-family:var(--font-mono);font-size:12px;">$1</code>');
    // Bold
    html = html.replace(/\*\*(.+?)\*\*/g, '<strong>$1</strong>');
    // Italic
    html = html.replace(/\*(.+?)\*/g, '<em>$1</em>');
    // Line breaks
    html = html.replace(/\n/g, '<br>');

    return html;
}

// ═══════════════════════════════════════════════════════════
// Canvas Drawer — Right-side panel within canvas for node inspection
// ═══════════════════════════════════════════════════════════
class CanvasDrawer {
    constructor() {
        this.drawer = $('#canvas-drawer');
        this.titleEl = $('#drawer-title');
        this.dotEl = $('#drawer-dot');
        this.contentEl = $('#drawer-content');
        this.closeBtn = $('#btn-drawer-close');
        this.ragOverlay = $('#rag-overlay');
        this.ragOverlayContent = $('#rag-overlay-content');
        this.ragOverlayClose = $('#btn-rag-overlay-close');
        this.ingestionEl = $('#ingestion-indicator');
        this.ingestionLabel = $('#ingestion-label');
        this.ingestionFill = $('#ingestion-fill');
        this.isOpen = false;
        this.currentAgent = null;
        this.currentData = null;
        this._expandedSkills = new Set(); // skillId → expanded detail
        this._expandedSections = new Set(['skills']); // default expanded
        this._expandedMCPs = new Set();

        this.closeBtn.addEventListener('click', () => this.close());
        this.ragOverlayClose.addEventListener('click', () => this.closeRAGOverlay());

        document.addEventListener('keydown', (e) => {
            if (e.key === 'Escape') {
                if (this.ragOverlay.style.display !== 'none') this.closeRAGOverlay();
                else if (this.isOpen) this.close();
            }
        });

        // ── Drag-to-resize handle ──────────────────────────
        const resizeHandle = document.createElement('div');
        resizeHandle.className = 'canvas-drawer__resize-handle';
        this.drawer.prepend(resizeHandle);

        let isResizing = false;
        let startX = 0;
        let startWidth = 0;

        resizeHandle.addEventListener('mousedown', (e) => {
            isResizing = true;
            startX = e.clientX;
            startWidth = this.drawer.offsetWidth;
            document.body.style.cursor = 'col-resize';
            document.body.style.userSelect = 'none';
            e.preventDefault();
        });

        document.addEventListener('mousemove', (e) => {
            if (!isResizing) return;
            const delta = startX - e.clientX; // dragging left = wider
            const newWidth = Math.min(700, Math.max(260, startWidth + delta));
            this.drawer.style.width = newWidth + 'px';
        });

        document.addEventListener('mouseup', () => {
            if (isResizing) {
                isResizing = false;
                document.body.style.cursor = '';
                document.body.style.userSelect = '';
            }
        });
    }

    async open(agentId, agentConfig) {
        this.currentAgent = agentId;
        this.dotEl.style.background = agentConfig.color;
        this.titleEl.textContent = agentConfig.label;
        this.isOpen = true;
        this.drawer.classList.add('canvas-drawer--open');

        // Fetch data for this agent
        await this.fetchAndRender(agentId);
    }

    /** Open drawer and scroll to a specific section */
    async openToSection(agentId, agentConfig, sectionId) {
        if (this.currentAgent !== agentId || !this.isOpen) {
            await this.open(agentId, agentConfig);
        }
        // Expand the target section
        this._expandedSections.add(sectionId);
        this.render();
        // Scroll to section after render
        requestAnimationFrame(() => {
            const sectionEl = this.contentEl.querySelector(`[data-section="${sectionId}"]`);
            if (sectionEl) {
                sectionEl.scrollIntoView({ behavior: 'smooth', block: 'start' });
            }
        });
    }

    close() {
        this.isOpen = false;
        this.currentAgent = null;
        this.drawer.classList.remove('canvas-drawer--open');
    }

    async fetchAndRender(agentId) {
        this.contentEl.innerHTML = '<div style="padding:16px;color:var(--text-muted);font-size:11px;">Loading…</div>';

        const [skillsRes, mcpsRes, workingRes, episodicRes, semanticRes] = await Promise.all([
            fetch(`${API_BASE}/api/node/${agentId}/skills`).then(r => r.json()).catch(() => null),
            fetch(`${API_BASE}/api/node/${agentId}/mcps`).then(r => r.json()).catch(() => null),
            fetch(`${API_BASE}/api/node/${agentId}/memory/working`).then(r => r.json()).catch(() => null),
            fetch(`${API_BASE}/api/node/${agentId}/memory/episodic?limit=10`).then(r => r.json()).catch(() => null),
            fetch(`${API_BASE}/api/node/${agentId}/memory/semantic`).then(r => r.json()).catch(() => null),
        ]);

        this.currentData = {
            skills: skillsRes,
            mcps: mcpsRes,
            working: workingRes,
            episodic: episodicRes,
            semantic: semanticRes,
        };
        this.render();
    }

    render() {
        if (!this.currentData) return;
        const { skills, mcps } = this.currentData;
        let html = '';

        // ── Skills Section ──
        html += this._renderSection('skills', '🎯 Skills', this._renderSkillsBody(skills));
        // ── MCPs Section ──
        html += this._renderSection('mcps', '🔌 MCPs', this._renderMCPsBody(mcps));
        // ── RAG Section ──
        html += this._renderSection('rag', '📄 RAG Context', this._renderRAGBody());
        // ── Memory Sections (Level 2) ──
        html += this._renderMemorySection('mem-working', '⚡ Working Memory', 'yellow', this._renderWorkingMemoryBody());
        html += this._renderMemorySection('mem-episodic', '📖 Episodic Memory', 'blue', this._renderEpisodicMemoryBody());
        html += this._renderMemorySection('mem-semantic', '🧠 Semantic Memory', 'green', this._renderSemanticMemoryBody());

        this.contentEl.innerHTML = html;
        this._attachEventListeners();
    }

    _renderSection(id, title, bodyHtml) {
        const isExpanded = this._expandedSections.has(id);
        const count = this._getSectionCount(id);
        return `
            <div class="drawer-section ${isExpanded ? 'drawer-section--expanded' : ''}" data-section="${id}">
                <div class="drawer-section__header" data-section-toggle="${id}">
                    <div class="drawer-section__title">
                        ${title}
                        <span class="drawer-section__count">${count}</span>
                    </div>
                    <span class="drawer-section__toggle">▶</span>
                </div>
                <div class="drawer-section__body">${bodyHtml}</div>
            </div>
        `;
    }

    _renderMemorySection(id, title, color, bodyHtml) {
        const isExpanded = this._expandedSections.has(id);
        const count = this._getSectionCount(id);
        return `
            <div class="drawer-section drawer-section--level2 ${isExpanded ? 'drawer-section--expanded' : ''}" data-section="${id}">
                <div class="drawer-section__header" data-section-toggle="${id}">
                    <div class="drawer-section__title">
                        <span class="drawer-section__dot drawer-section__dot--${color}"></span>
                        ${title}
                        <span class="drawer-section__count">${count}</span>
                    </div>
                    <span class="drawer-section__toggle">▶</span>
                </div>
                <div class="drawer-section__body">${bodyHtml}</div>
            </div>
        `;
    }

    _getSectionCount(id) {
        if (!this.currentData) return '';
        if (id === 'skills') {
            const s = this.currentData.skills;
            if (!s) return '0';
            return `${(s.loaded || []).length}/${s.totalAvailable || 0}`;
        }
        if (id === 'mcps') {
            const m = this.currentData.mcps;
            return m ? `${(m.servers || []).length}` : '0';
        }
        if (id === 'rag') return '';
        if (id === 'mem-working') {
            const w = this.currentData.working;
            return w?.status === 'active' ? 'active' : 'idle';
        }
        if (id === 'mem-episodic') {
            const e = this.currentData.episodic;
            return e?.total != null ? `${e.total}` : '';
        }
        if (id === 'mem-semantic') {
            const s = this.currentData.semantic;
            return s?.totalQueries != null ? `${s.totalQueries} queries` : '';
        }
        return '';
    }

    _renderSkillsBody(skills) {
        if (!skills) return '<div style="color:var(--text-muted);font-size:10px;">No skill data available</div>';

        let html = '';

        // Loaded skills
        if (skills.loaded && skills.loaded.length > 0) {
            html += '<div style="margin-bottom:6px;font-size:9px;color:var(--text-muted);text-transform:uppercase;letter-spacing:0.5px;">Loaded</div>';
            html += '<div class="skill-pills">';
            for (const skill of skills.loaded) {
                const scoreText = skill.relevanceScore !== null ? skill.relevanceScore.toFixed(2) : '';
                html += `
                    <div class="skill-pill skill-pill--loaded" data-skill-id="${escapeHtml(skill.id)}" title="${escapeHtml(skill.description)}">
                        <span class="skill-pill__dot"></span>
                        ${escapeHtml(skill.name)}
                        ${scoreText ? `<span class="skill-pill__score">${scoreText}</span>` : ''}
                    </div>
                `;
            }
            html += '</div>';

            // Expanded details for loaded skills
            for (const skill of skills.loaded) {
                if (this._expandedSkills.has(skill.id)) {
                    html += this._renderSkillDetail(skill);
                }
            }
        }

        // Available (not loaded) skills
        if (skills.available && skills.available.length > 0) {
            html += '<div style="margin-top:8px;margin-bottom:6px;font-size:9px;color:var(--text-muted);text-transform:uppercase;letter-spacing:0.5px;">Available</div>';
            html += '<div class="skill-pills">';
            for (const skill of skills.available) {
                html += `
                    <div class="skill-pill skill-pill--available" data-skill-id="${escapeHtml(skill.id)}" title="${escapeHtml(skill.description || '')}">
                        <span class="skill-pill__dot"></span>
                        ${escapeHtml(skill.name)}
                    </div>
                `;
            }
            html += '</div>';

            // Expanded details for available skills
            for (const skill of skills.available) {
                if (this._expandedSkills.has(skill.id)) {
                    html += this._renderSkillDetail(skill);
                }
            }
        }

        // Recent events timeline
        if (skills.recentEvents && skills.recentEvents.length > 0) {
            html += '<div style="margin-top:10px;margin-bottom:4px;font-size:9px;color:var(--text-muted);text-transform:uppercase;letter-spacing:0.5px;">Recent Activity</div>';
            html += '<div style="max-height:100px;overflow-y:auto;">';
            for (const ev of skills.recentEvents.slice(0, 8)) {
                const time = new Date(ev.timestamp).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', second: '2-digit' });
                const icon = ev.type === 'skill:loaded' ? '🟢' : ev.type === 'skill:unloaded' ? '⚫' : '📊';
                const score = ev.relevanceScore !== undefined ? ` (${ev.relevanceScore.toFixed(2)})` : '';
                html += `<div style="font-size:9px;padding:2px 0;display:flex;gap:4px;align-items:center;color:var(--text-muted);">
                    <span style="flex-shrink:0">${icon}</span>
                    <span style="font-family:var(--font-mono);flex-shrink:0">${time}</span>
                    <span style="color:var(--text-secondary)">${escapeHtml(ev.skillName || ev.skillId)}${score}</span>
                </div>`;
            }
            html += '</div>';
        }

        return html;
    }

    _renderSkillDetail(skill) {
        return `
            <div class="skill-pill-detail" data-detail-for="${escapeHtml(skill.id)}">
                <div class="skill-pill-detail__desc">${escapeHtml(skill.description || 'No description')}</div>
                <div class="skill-pill-detail__meta">
                    <span>📦 ${escapeHtml(skill.category || 'builtin')}</span>
                    ${skill.loadCount ? `<span>🔄 ${skill.loadCount}×</span>` : ''}
                    ${skill.lastLoaded ? `<span>🕐 ${new Date(skill.lastLoaded).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}</span>` : ''}
                    ${skill.skipReason ? `<span style="color:var(--accent-warning);">⏭ ${escapeHtml(skill.skipReason)}</span>` : ''}
                </div>
            </div>
        `;
    }

    _renderMCPsBody(mcps) {
        if (!mcps || !mcps.servers || mcps.servers.length === 0) {
            return '<div style="color:var(--text-muted);font-size:10px;">No MCP servers attached</div>';
        }

        let html = '';
        for (const server of mcps.servers) {
            const isExpanded = this._expandedMCPs.has(server.id);
            html += `
                <div class="mcp-card ${isExpanded ? 'mcp-card--expanded' : ''}" data-mcp-id="${escapeHtml(server.id)}">
                    <div class="mcp-card__header">
                        <div class="mcp-card__name">
                            <span class="mcp-card__status-dot"></span>
                            ${escapeHtml(server.name)}
                        </div>
                        <div class="mcp-card__badges">
                            <span class="mcp-card__badge mcp-card__badge--transport">${escapeHtml(server.transport || 'stdio')}</span>
                        </div>
                    </div>
                    ${server.description ? `<div style="font-size:9px;color:var(--text-muted);margin-top:4px;">${escapeHtml(server.description)}</div>` : ''}
                    <div class="mcp-card__tools">
                        <div style="font-size:9px;color:var(--text-muted);font-style:italic;">Tools discovered at runtime</div>
                    </div>
                </div>
            `;
        }

        // Recent tool calls
        if (mcps.recentToolCalls && mcps.recentToolCalls.length > 0) {
            html += '<div style="margin-top:8px;margin-bottom:4px;font-size:9px;color:var(--text-muted);text-transform:uppercase;letter-spacing:0.5px;">Recent Tool Calls</div>';
            html += '<div class="mcp-call-log">';
            for (const call of mcps.recentToolCalls) {
                const time = new Date(call.timestamp).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', second: '2-digit' });
                html += `
                    <div class="mcp-call-entry">
                        <span class="mcp-call-entry__status ${call.success ? 'mcp-call-entry__status--ok' : 'mcp-call-entry__status--err'}"></span>
                        <span class="mcp-call-entry__time">${time}</span>
                        <span class="mcp-call-entry__tool">${escapeHtml(call.toolName)}</span>
                        <span class="mcp-call-entry__latency">${call.latencyMs}ms</span>
                    </div>
                `;
            }
            html += '</div>';
        }

        return html;
    }

    _renderRAGBody() {
        // RAG data is primarily real-time via SSE; show what we have from context
        const agentCtx = window.__baseclaw?.inspector?.agentContext?.[this.currentAgent];
        const ragChunks = agentCtx?.ragChunks || 0;

        if (ragChunks === 0) {
            return '<div style="color:var(--text-muted);font-size:10px;">No RAG context loaded. Upload a document to populate.</div>';
        }

        return `
            <div class="rag-source">
                <div class="rag-source__header">
                    <div class="rag-source__name">📄 Uploaded Documents</div>
                    <div class="rag-source__chunks">${ragChunks} chunks</div>
                </div>
            </div>
            <div style="font-size:9px;color:var(--text-muted);margin-top:4px;">
                RAG chunks are loaded into all active agents. Upload documents via the 📎 button.
            </div>

        `;
    }

    _renderWorkingMemoryBody() {
        const d = this.currentData?.working;
        if (!d) return '<div style="color:var(--text-muted);font-size:10px;">No working memory data.</div>';

        if (d.status === 'idle' || !d.workingMemory) {
            return '<div class="mem-idle-badge">Working Memory cleared — idle</div>';
        }

        const wm = d.workingMemory;
        const pct = wm.tokenUsage?.percentage || 0;
        const barColor = pct > 80 ? '#ef4444' : pct > 50 ? '#f59e0b' : '#22c55e';

        let html = '';

        // Task & goal
        html += `<div class="mem-row"><span class="mem-label">Task:</span> ${escapeHtml(wm.taskDescription || '—')}</div>`;
        html += `<div class="mem-row"><span class="mem-label">Goal:</span> ${escapeHtml(wm.currentGoal || '—')}</div>`;

        // Token usage bar
        html += `
            <div class="mem-token-bar">
                <div class="mem-token-bar__label">Tokens: ${(wm.tokenUsage?.current || 0).toLocaleString()} / ${(wm.tokenUsage?.max || 0).toLocaleString()} (${pct}%)</div>
                <div class="mem-token-bar__track">
                    <div class="mem-token-bar__fill" style="width:${pct}%;background:${barColor}"></div>
                </div>
            </div>
        `;

        // RAG items — just count + sources
        if (wm.ragResults && wm.ragResults.length > 0) {
            const sources = [...new Set(wm.ragResults.map(r => r.source || 'unknown'))];
            html += `<div class="mem-row"><span class="mem-label">Context:</span> ${wm.ragResults.length} items from ${sources.join(', ')}</div>`;
        }

        return html;
    }

    _renderEpisodicMemoryBody() {
        const d = this.currentData?.episodic;
        if (!d) return '<div style="color:var(--text-muted);font-size:10px;">No episodic data.</div>';

        if (!d.episodes || d.episodes.length === 0) {
            return '<div style="color:var(--text-muted);font-size:10px;">No episodes recorded yet.</div>';
        }

        let html = `<div style="font-size:9px;color:var(--text-muted);margin-bottom:6px;">${d.total} total episodes</div>`;
        html += '<div class="memory-episodes">';
        for (const ep of d.episodes) {
            const time = ep.createdAt ? new Date(ep.createdAt).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' }) : '';
            const date = ep.createdAt ? new Date(ep.createdAt).toLocaleDateString([], { month: 'short', day: 'numeric' }) : '';
            const epId = ep.id || `ep-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`;
            html += `
                <div class="mem-episode-row" data-ep-id="${escapeHtml(epId)}" style="cursor:pointer;padding:6px 0;border-bottom:1px solid rgba(255,255,255,0.04);">
                    <div style="display:flex;justify-content:space-between;align-items:baseline;gap:6px;">
                        <div style="font-size:10px;color:var(--text-primary);flex:1;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;">${escapeHtml((ep.taskDescription || '—').slice(0, 80))}</div>
                        <span style="font-size:9px;color:var(--text-muted);white-space:nowrap;">${date} ${time} ▸</span>
                    </div>
                    <div class="mem-episode-detail" id="ep-detail-${escapeHtml(epId)}" style="display:none;margin-top:6px;padding:8px;background:rgba(0,0,0,0.25);border-radius:6px;border:1px solid rgba(255,255,255,0.06);">
                        <div style="font-size:9px;color:var(--text-muted);text-transform:uppercase;margin-bottom:4px;letter-spacing:0.04em;">Task</div>
                        <div style="font-size:10px;color:var(--text-primary);margin-bottom:8px;line-height:1.4;word-break:break-word;">${escapeHtml(ep.taskDescription || '—')}</div>
                        <div style="font-size:9px;color:var(--text-muted);text-transform:uppercase;margin-bottom:4px;letter-spacing:0.04em;">Outcome</div>
                        <div style="font-size:10px;color:var(--text-secondary);line-height:1.4;word-break:break-word;">${escapeHtml(ep.outcome || '—')}</div>
                    </div>
                </div>
            `;
        }
        html += '</div>';

        return html;
    }

    _renderSemanticMemoryBody() {
        const d = this.currentData?.semantic;
        if (!d) return '<div style="color:var(--text-muted);font-size:10px;">No semantic data.</div>';

        let html = '';

        // Recent queries — text + time
        if (d.recentQueries && d.recentQueries.length > 0) {
            html += `<div class="mem-subsection-title">Recent Queries (${d.recentQueries.length})</div>`;
            html += d.recentQueries.slice(0, 10).map((q, idx) => {
                const nsColor = q.namespace === 'knowledge' ? '#a78bfa' : '#60a5fa';
                const nsLabel = q.namespace === 'knowledge' ? 'KNW' : 'RAG';
                let resultsHtml = '';
                if (q.results && q.results.length > 0) {
                    resultsHtml = q.results.map(r => `
                        <div style="padding:4px 0;border-bottom:1px solid rgba(255,255,255,0.04);">
                            <div style="font-size:10px;color:var(--text-primary);line-height:1.4;word-break:break-word;">${escapeHtml(r.content || '—')}</div>
                            <div style="font-size:9px;color:var(--text-muted);margin-top:2px;">Score: ${(r.score * 100).toFixed(0)}% · ${escapeHtml(r.source || '')}</div>
                        </div>
                    `).join('');
                } else {
                    resultsHtml = '<div style="font-size:9px;color:var(--text-muted);">No results returned.</div>';
                }
                return `
                <div class="sem-query-row" data-sem-idx="${idx}" style="cursor:pointer;padding:6px 0;border-bottom:1px solid rgba(255,255,255,0.04);">
                    <div style="display:flex;align-items:center;gap:6px;">
                        <span style="font-size:8px;font-weight:600;padding:1px 5px;border-radius:3px;background:${nsColor};color:#000;letter-spacing:0.03em;">${nsLabel}</span>
                        <span style="font-size:10px;color:var(--text-primary);flex:1;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;">🔍 ${escapeHtml((q.query || '').slice(0, 60))}</span>
                        <span style="font-size:9px;color:var(--text-muted);white-space:nowrap;">${q.resultCount} · ${q.latencyMs}ms ▸</span>
                    </div>
                    <div class="sem-query-detail" style="display:none;margin-top:6px;padding:8px;background:rgba(0,0,0,0.25);border-radius:6px;border:1px solid rgba(255,255,255,0.06);">
                        <div style="font-size:9px;color:var(--text-muted);text-transform:uppercase;margin-bottom:4px;letter-spacing:0.04em;">Results (${q.resultCount})</div>
                        ${resultsHtml}
                    </div>
                </div>
            `}).join('');
        } else {
            html += '<div style="color:var(--text-muted);font-size:10px;margin:4px 0;">No semantic queries recorded.</div>';
        }

        // Query tool
        html += `
            <div class="mem-subsection-title" style="margin-top:8px;">Query Tool</div>
            <div class="semantic-query-tool">
                <div class="semantic-query-tool__input-group">
                    <input type="text" id="mem-semantic-query-input" class="drawer-search-input" placeholder="Enter query…">
                    <select id="mem-semantic-ns-select" class="drawer-select">
                        <option value="rag">rag</option>
                        <option value="knowledge">knowledge</option>
                    </select>
                    <input type="number" id="mem-semantic-topk" class="drawer-number-input" value="5" min="1" max="20" title="Top K">
                    <button id="mem-semantic-query-btn" class="drawer-button">Query</button>
                </div>
                <div id="mem-semantic-query-results" class="semantic-query-results">
                    <div style="color:var(--text-muted);font-size:10px;">Enter a query to search semantic memory.</div>
                </div>
            </div>
        `;

        return html;
    }

    _attachEventListeners() {
        // Section toggle
        this.contentEl.querySelectorAll('[data-section-toggle]').forEach(el => {
            el.addEventListener('click', () => {
                const id = el.dataset.sectionToggle;
                if (this._expandedSections.has(id)) {
                    this._expandedSections.delete(id);
                } else {
                    this._expandedSections.add(id);
                }
                this.render();
            });
        });

        // Skill pill click → expand detail
        this.contentEl.querySelectorAll('.skill-pill').forEach(el => {
            el.addEventListener('click', () => {
                const skillId = el.dataset.skillId;
                if (this._expandedSkills.has(skillId)) {
                    this._expandedSkills.delete(skillId);
                } else {
                    this._expandedSkills.add(skillId);
                }
                this.render();
            });
        });

        // MCP card click → expand tools
        this.contentEl.querySelectorAll('.mcp-card').forEach(el => {
            el.addEventListener('click', () => {
                const mcpId = el.dataset.mcpId;
                if (this._expandedMCPs.has(mcpId)) {
                    this._expandedMCPs.delete(mcpId);
                } else {
                    this._expandedMCPs.add(mcpId);
                }
                this.render();
            });
        });

        // Episode row click → toggle detail pane
        this.contentEl.querySelectorAll('.mem-episode-row[data-ep-id]').forEach(el => {
            el.addEventListener('click', () => {
                const detail = el.querySelector('.mem-episode-detail');
                if (detail) {
                    detail.style.display = detail.style.display === 'none' ? 'block' : 'none';
                    // Toggle the arrow
                    const arrow = el.querySelector('span:last-child');
                    if (arrow && arrow.textContent.includes('▸')) {
                        arrow.textContent = arrow.textContent.replace('▸', '▾');
                    } else if (arrow && arrow.textContent.includes('▾')) {
                        arrow.textContent = arrow.textContent.replace('▾', '▸');
                    }
                }
            });
        });

        // Semantic query row click → toggle result detail
        this.contentEl.querySelectorAll('.sem-query-row[data-sem-idx]').forEach(el => {
            el.addEventListener('click', () => {
                const detail = el.querySelector('.sem-query-detail');
                if (detail) {
                    detail.style.display = detail.style.display === 'none' ? 'block' : 'none';
                    const arrow = el.querySelector('span:last-child');
                    if (arrow && arrow.textContent.includes('▸')) {
                        arrow.textContent = arrow.textContent.replace('▸', '▾');
                    } else if (arrow && arrow.textContent.includes('▾')) {
                        arrow.textContent = arrow.textContent.replace('▾', '▸');
                    }
                }
            });
        });

        // Episodic search
        const searchInput = this.contentEl.querySelector('#mem-episodic-search');
        if (searchInput) {
            searchInput.addEventListener('keydown', async (e) => {
                if (e.key !== 'Enter') return;
                const q = searchInput.value.trim();
                if (!q || !this.currentAgent) return;
                try {
                    const res = await fetch(`${API_BASE}/api/node/${this.currentAgent}/memory/episodic/search?q=${encodeURIComponent(q)}`);
                    const data = await res.json();
                    this.currentData.episodic = { ...this.currentData.episodic, episodes: data.episodes, total: data.total, searchQuery: q };
                    this.render();
                } catch { /* ignore */ }
            });
        }

        // Semantic query tool
        const queryBtn = this.contentEl.querySelector('#mem-semantic-query-btn');
        if (queryBtn) {
            queryBtn.addEventListener('click', async () => {
                const queryInput = this.contentEl.querySelector('#mem-semantic-query-input');
                const nsSelect = this.contentEl.querySelector('#mem-semantic-ns-select');
                const topKInput = this.contentEl.querySelector('#mem-semantic-topk');
                const resultsContainer = this.contentEl.querySelector('#mem-semantic-query-results');
                if (!queryInput || !nsSelect || !resultsContainer || !this.currentAgent) return;

                const q = queryInput.value.trim();
                if (!q) return;

                resultsContainer.innerHTML = '<div style="color:var(--text-muted);font-size:10px;">Querying…</div>';
                queryBtn.disabled = true;

                try {
                    const res = await fetch(`${API_BASE}/api/node/${this.currentAgent}/memory/semantic/query`, {
                        method: 'POST',
                        headers: { 'Content-Type': 'application/json' },
                        body: JSON.stringify({
                            query: q,
                            namespace: nsSelect.value,
                            topK: parseInt(topKInput?.value || '5'),
                        }),
                    });
                    const data = await res.json();

                    if (data.error) {
                        resultsContainer.innerHTML = `<div style="color:#ef4444;font-size:10px;">${data.error}: ${data.message || ''}</div>`;
                        return;
                    }

                    if (!data.results || data.results.length === 0) {
                        resultsContainer.innerHTML = '<div style="color:var(--text-muted);font-size:10px;">No results found.</div>';
                        return;
                    }

                    resultsContainer.innerHTML = data.results.map((r, i) => `
                        <div class="mem-query-result">
                            <div class="mem-query-result__score">#${i + 1} · ${(r.score * 100).toFixed(1)}%</div>
                            <div class="mem-query-result__content">${escapeHtml((r.content || '').slice(0, 200))}${(r.content || '').length > 200 ? '…' : ''}</div>
                        </div>
                    `).join('');
                } catch (err) {
                    resultsContainer.innerHTML = `<div style="color:#ef4444;font-size:10px;">Error: ${err.message}</div>`;
                } finally {
                    queryBtn.disabled = false;
                }
            });
        }


    }

    // Called by InspectorManager when skills change via SSE
    onSkillEvent(agentType, eventType) {
        if (this.isOpen && this.currentAgent === agentType) {
            // Re-fetch and re-render the drawer
            this.fetchAndRender(agentType);
        }
    }

    // ── RAG Overlay ──
    showRAGOverlay(nodeEl, ragChunks) {
        const rect = nodeEl.getBoundingClientRect();
        const canvasRect = document.getElementById('canvas-area').getBoundingClientRect();

        this.ragOverlay.style.left = (rect.left - canvasRect.left + rect.width + 10) + 'px';
        this.ragOverlay.style.top = (rect.top - canvasRect.top) + 'px';
        this.ragOverlay.style.display = '';

        this.ragOverlayContent.innerHTML = ragChunks > 0
            ? `<div class="rag-source">
                <div class="rag-source__header">
                    <div class="rag-source__name">📄 RAG Chunks</div>
                    <div class="rag-source__chunks">${ragChunks} indexed</div>
                </div>
               </div>
               <div style="font-size:9px;color:var(--text-muted);margin-top:4px;">
                Chunks are loaded from uploaded documents and queried per agent activation.
               </div>`
            : '<div style="color:var(--text-muted);font-size:10px;">No RAG chunks indexed yet.</div>';
    }

    closeRAGOverlay() {
        this.ragOverlay.style.display = 'none';
    }

    // ── Ingestion Indicator ──
    showIngestion(filename) {
        this.ingestionEl.style.display = '';
        this.ingestionLabel.textContent = `📥 ${filename} — Parsing…`;
        this.ingestionFill.style.width = '10%';
    }

    updateIngestion(stage, filename, progress) {
        if (!this.ingestionEl || this.ingestionEl.style.display === 'none') return;
        const stages = { parsing: 20, chunking: 50, embedding: 80, stored: 100 };
        this.ingestionLabel.textContent = `📥 ${filename} — ${stage}`;
        this.ingestionFill.style.width = (stages[stage.toLowerCase()] || progress || 50) + '%';
    }

    completeIngestion(filename, chunkCount) {
        this.ingestionLabel.textContent = `✅ ${filename} — ${chunkCount} chunks stored`;
        this.ingestionFill.style.width = '100%';
        setTimeout(() => {
            this.ingestionEl.style.display = 'none';
            this.ingestionFill.style.width = '0%';
        }, 3000);
    }
}

// ═══════════════════════════════════════════════════════════
// Node Inspector — Detail panel for routing transitions
// ═══════════════════════════════════════════════════════════
class NodeInspector {
    constructor() {
        this.overlay = $('#node-inspector-overlay');
        this.titleEl = $('#inspector-title');
        this.dotEl = $('#inspector-dot');
        this.metaEl = $('#inspector-meta');
        this.contentEl = $('#inspector-content');
        this.closeBtn = $('#btn-inspector-close');
        this.treeBtnEl = $('#btn-view-tree');
        this.jsonBtnEl = $('#btn-view-json');
        this.currentData = null;
        this.currentView = 'tree';

        this.closeBtn.addEventListener('click', () => this.close());
        this.overlay.addEventListener('click', (e) => {
            if (e.target === this.overlay) this.close();
        });

        this.treeBtnEl.addEventListener('click', () => this.setView('tree'));
        this.jsonBtnEl.addEventListener('click', () => this.setView('json'));

        // ESC to close
        document.addEventListener('keydown', (e) => {
            if (e.key === 'Escape' && this.overlay.classList.contains('node-inspector-overlay--active')) {
                this.close();
            }
        });
    }

    open(data) {
        this.currentData = data;
        this.overlay.classList.add('node-inspector-overlay--active');

        // Header
        this.dotEl.style.background = data.color;
        this.titleEl.textContent = `${data.label} — ${data.info}`;

        // Meta bar
        const payload = data.payload || {};
        this.metaEl.innerHTML = `
            <div class="node-inspector-panel__meta-item">
                <span class="node-inspector-panel__meta-label">Node:</span>
                <span class="node-inspector-panel__meta-value">${escapeHtml(data.node)}</span>
            </div>
            <div class="node-inspector-panel__meta-item">
                <span class="node-inspector-panel__meta-label">Agent:</span>
                <span class="node-inspector-panel__meta-value">${escapeHtml(payload.currentAgent || data.node)}</span>
            </div>
            <div class="node-inspector-panel__meta-item">
                <span class="node-inspector-panel__meta-label">Phase:</span>
                <span class="node-inspector-panel__meta-value">${escapeHtml(payload.phase || '—')}</span>
            </div>
            <div class="node-inspector-panel__meta-item">
                <span class="node-inspector-panel__meta-label">Time:</span>
                <span class="node-inspector-panel__meta-value">${escapeHtml(data.timestamp)}</span>
            </div>
        `;

        this.renderView();
    }

    close() {
        this.overlay.classList.remove('node-inspector-overlay--active');
    }

    setView(view) {
        this.currentView = view;
        this.treeBtnEl.classList.toggle('node-inspector-panel__view-btn--active', view === 'tree');
        this.jsonBtnEl.classList.toggle('node-inspector-panel__view-btn--active', view === 'json');
        this.renderView();
    }

    renderView() {
        if (!this.currentData) return;

        if (this.currentView === 'json') {
            this.contentEl.innerHTML = `<div class="inspector-json">${this.syntaxHighlight(this.currentData.payload)}</div>`;
        } else {
            this.contentEl.innerHTML = '';
            const tree = this.buildTree(this.currentData.payload, '', true);
            this.contentEl.appendChild(tree);
        }
    }

    // Syntax-highlighted JSON
    syntaxHighlight(obj) {
        const json = JSON.stringify(obj, null, 2);
        return json.replace(
            /("(\\u[a-zA-Z0-9]{4}|\\[^u]|[^\\"])*"(\s*:)?|\b(true|false|null)\b|-?\d+(?:\.\d*)?(?:[eE][+\-]?\d+)?)/g,
            (match) => {
                let cls = 'json-number';
                if (/^"/.test(match)) {
                    cls = /:$/.test(match) ? 'json-key' : 'json-string';
                } else if (/true|false/.test(match)) {
                    cls = 'json-boolean';
                } else if (/null/.test(match)) {
                    cls = 'json-null';
                }
                return `<span class="${cls}">${escapeHtml(match)}</span>`;
            }
        );
    }

    // Recursive tree builder
    buildTree(data, key = '', isRoot = false) {
        const node = document.createElement('div');
        node.className = 'tree-node';

        if (data === null || data === undefined) {
            node.innerHTML = `<div class="tree-node__row">
                ${key ? `<span class="tree-node__key">${escapeHtml(key)}</span><span class="tree-node__separator">:</span>` : ''}
                <span class="tree-node__value tree-node__value--null">${data === null ? 'null' : 'undefined'}</span>
            </div>`;
            return node;
        }

        if (typeof data === 'string') {
            const isLong = data.length > 120;
            const display = isLong ? data.substring(0, 120) + '…' : data;
            const row = document.createElement('div');
            row.className = 'tree-node__row';
            row.innerHTML = `
                ${key ? `<span class="tree-node__key">${escapeHtml(key)}</span><span class="tree-node__separator">:</span>` : ''}
                <span class="tree-node__value tree-node__value--string">"${escapeHtml(display)}"</span>
            `;
            if (isLong) {
                row.style.cursor = 'pointer';
                row.title = 'Click to expand';
                let expanded = false;
                row.addEventListener('click', () => {
                    expanded = !expanded;
                    const valEl = row.querySelector('.tree-node__value');
                    valEl.textContent = expanded ? `"${data}"` : `"${display}"`;
                });
            }
            node.appendChild(row);
            return node;
        }

        if (typeof data === 'number' || typeof data === 'boolean') {
            node.innerHTML = `<div class="tree-node__row">
                ${key ? `<span class="tree-node__key">${escapeHtml(key)}</span><span class="tree-node__separator">:</span>` : ''}
                <span class="tree-node__value tree-node__value--${typeof data}">${data}</span>
            </div>`;
            return node;
        }

        // Object or Array
        const isArray = Array.isArray(data);
        const entries = isArray ? data.map((v, i) => [i, v]) : Object.entries(data);
        const typeLabel = isArray ? `Array(${entries.length})` : `Object{${entries.length}}`;

        const row = document.createElement('div');
        row.className = 'tree-node__row';
        row.innerHTML = `
            <span class="tree-node__toggle tree-node__toggle--open">▶</span>
            ${key ? `<span class="tree-node__key">${escapeHtml(String(key))}</span><span class="tree-node__separator">:</span>` : ''}
            <span class="tree-node__value tree-node__value--type">${typeLabel}</span>
        `;
        node.appendChild(row);

        const children = document.createElement('div');
        children.className = 'tree-node__children';

        for (const [k, v] of entries) {
            children.appendChild(this.buildTree(v, String(k)));
        }
        node.appendChild(children);

        // Toggle collapse
        const toggle = row.querySelector('.tree-node__toggle');
        toggle.addEventListener('click', () => {
            const isOpen = toggle.classList.toggle('tree-node__toggle--open');
            children.classList.toggle('tree-node__children--collapsed', !isOpen);
        });

        return node;
    }
}



// ═══ Memory Timeline removed — memory info is centralized in the drawer ═══


class InspectorManager {
    constructor(flowViz) {
        this.flowViz = flowViz;
        this.initialized = false;
        this.sse = null;
        this.reconnectDelay = 1000;
        this.maxReconnectDelay = 30000;

        // Per-agent context state
        this.agentContext = {};
        for (const key of Object.keys(AGENTS)) {
            this.agentContext[key] = { skills: [], mcps: [], ragChunks: 0, memoryResults: 0, memoryEvents: [] };
        }
    }

    activate() {
        if (this.initialized) return;
        this.initialized = true;

        this.fetchInitialData();
        this.connectSSE();
    }

    async fetchInitialData() {
        // Fetch MCP registry to pre-populate agent context panels
        try {
            const res = await fetch(`${API_BASE}/api/mcp/registry`);
            if (res.ok) {
                const data = await res.json();
                for (const server of (data.servers || [])) {
                    const agentTypes = server.agentTypes === 'all' ? Object.keys(AGENTS) : server.agentTypes;
                    for (const at of agentTypes) {
                        if (this.agentContext[at]) {
                            if (!this.agentContext[at].mcps.includes(server.name)) {
                                this.agentContext[at].mcps.push(server.name);
                            }
                        }
                    }
                }
                // Update panels
                for (const at of Object.keys(this.agentContext)) {
                    this.flowViz.updateContextPanel(at, this.agentContext[at]);
                }
            }
        } catch { /* non-critical */ }

        // Wait for skill data to load, then re-render panels with skill explorer
        await this.flowViz._fetchAvailableSkills();
        for (const at of Object.keys(this.agentContext)) {
            this.flowViz.updateContextPanel(at, this.agentContext[at]);
        }
    }

    connectSSE() {
        const url = `${API_BASE}/api/inspector/events`;
        const es = new EventSource(url);
        this.sse = es;
        const sseEl = document.getElementById('sys-sse-status');

        es.addEventListener('connected', () => {
            if (sseEl) { sseEl.textContent = 'Live'; sseEl.className = 'system-float__value system-float__value--ok'; }
            this.reconnectDelay = 1000;
        });

        // Skill events
        es.addEventListener('skill:loaded', (e) => {
            const ev = JSON.parse(e.data);
            const at = ev.data?.agentType;
            if (at && this.agentContext[at]) {
                const name = ev.data.skillName || ev.data.skillId;
                if (!this.agentContext[at].skills.includes(name)) {
                    this.agentContext[at].skills.push(name);
                }
                this.flowViz.updateContextPanel(at, this.agentContext[at]);
                // Notify CanvasDrawer of skill change
                if (this.canvasDrawer) {
                    this.canvasDrawer.onSkillEvent(at, 'skill:loaded');
                    // Node pulse animation if drawer is closed
                    if (!this.canvasDrawer.isOpen || this.canvasDrawer.currentAgent !== at) {
                        const nodeEl = this.flowViz.nodeEls[at];
                        if (nodeEl) {
                            nodeEl.classList.add('agent-html-node--skill-change');
                            setTimeout(() => nodeEl.classList.remove('agent-html-node--skill-change'), 600);
                        }
                    }
                }
            }
        });

        es.addEventListener('skill:unloaded', (e) => {
            const ev = JSON.parse(e.data);
            const at = ev.data?.agentType;
            if (at && this.agentContext[at]) {
                this.agentContext[at].skills = this.agentContext[at].skills.filter(s => s !== (ev.data.skillName || ev.data.skillId));
                this.flowViz.updateContextPanel(at, this.agentContext[at]);
                // Notify CanvasDrawer of skill change
                if (this.canvasDrawer) {
                    this.canvasDrawer.onSkillEvent(at, 'skill:unloaded');
                }
            }
        });

        // Context loaded (summary)
        es.addEventListener('context:loaded', (e) => {
            const ev = JSON.parse(e.data);
            const at = ev.data?.agentType;
            if (at && this.agentContext[at]) {
                this.agentContext[at].ragChunks = ev.data.ragChunks || 0;
                this.agentContext[at].memoryResults = ev.data.memoryResults || 0;
                this.flowViz.updateContextPanel(at, this.agentContext[at]);
            }
        });

        // Context unloaded — clear per-task dynamic state
        es.addEventListener('context:unloaded', (e) => {
            const ev = JSON.parse(e.data);
            const at = ev.data?.agentType;
            if (at && this.agentContext[at]) {
                // Clear skills that were loaded for this task
                this.agentContext[at].skills = [];
                this.agentContext[at].ragChunks = 0;
                this.agentContext[at].memoryResults = 0;
                this.flowViz.updateContextPanel(at, this.agentContext[at]);
            }
        });

        // RAG loaded
        es.addEventListener('rag:loaded', (e) => {
            const ev = JSON.parse(e.data);
            const at = ev.data?.agentType;
            if (at && this.agentContext[at]) {
                this.agentContext[at].ragChunks = ev.data.chunkCount || 0;
                this.flowViz.updateContextPanel(at, this.agentContext[at]);
            }
            // Pipeline completion notification → chat
            if (ev.data?.pipelineSuccess !== undefined) {
                const sources = ev.data.sources || [];
                const filename = sources[0] || 'unknown';
                const detail = ev.data.pipelineSuccess
                    ? `✅ "${filename}" processed — ${ev.data.chunkCount} chunks indexed (${((ev.data.durationMs || 0) / 1000).toFixed(1)}s)`
                    : `❌ "${filename}" processing failed: ${ev.data.error || 'unknown error'}`;
                document.dispatchEvent(new CustomEvent('rag-pipeline-complete', { detail }));
                // Update ingestion indicator
                if (this.canvasDrawer) {
                    if (ev.data.pipelineSuccess) {
                        this.canvasDrawer.completeIngestion(filename, ev.data.chunkCount);
                    }
                    // Refresh drawer if open for any agent
                    if (this.canvasDrawer.isOpen) {
                        this.canvasDrawer.fetchAndRender(this.canvasDrawer.currentAgent);
                    }
                }
                // Auto-refresh heartbeat RAG row + modal
                this._refreshHeartbeatRAG();
                if (window.__baseclaw?.systemModal?.activeSection === 'rag' &&
                    window.__baseclaw?.systemModal?.overlayEl?.style?.display !== 'none') {
                    window.__baseclaw.systemModal._renderRAGFiles();
                }
            }
        });

        // Memory loaded
        es.addEventListener('memory:loaded', (e) => {
            const ev = JSON.parse(e.data);
            const at = ev.data?.agentType;
            if (at && this.agentContext[at]) {
                this.agentContext[at].memoryResults = (ev.data.episodicCount || 0) + (ev.data.semanticCount || 0);
                this.flowViz.updateContextPanel(at, this.agentContext[at]);
            }
        });

        // Memory Inspector events → timeline + drawer refresh
        const memoryEventTypes = [
            'memory:working_loaded', 'memory:working_cleared',
            'memory:episode_written', 'memory:semantic_query',
            'memory:semantic_write', 'memory:hitl_event', 'memory:feedback_loop'
        ];
        for (const evtType of memoryEventTypes) {
            es.addEventListener(evtType, (e) => {
                const ev = JSON.parse(e.data);

                // Store event data on agent context
                const at = ev.data?.agentType;
                if (at && this.agentContext[at]) {
                    const layer = evtType.includes('working') ? 'working' : evtType.includes('episod') ? 'episodic' : 'semantic';
                    this.agentContext[at].memoryEvents.push({
                        id: `${evtType}-${Date.now()}`,
                        type: evtType,
                        layer,
                        timestamp: Date.now(),
                        data: ev.data,
                    });
                    this.agentContext[at].memoryResults = this.agentContext[at].memoryEvents.length;
                    this.flowViz.updateContextPanel(at, this.agentContext[at]);
                }
                // Refresh drawer if agent is currently open
                if (this.canvasDrawer?.currentAgent === ev.data?.agentType) {
                    this.canvasDrawer.fetchAndRender(this.canvasDrawer.currentAgent);
                }
            });
        }

        es.onerror = () => {
            if (sseEl) { sseEl.textContent = 'Reconnecting…'; sseEl.className = 'system-float__value system-float__value--warn'; }
            es.close();
            setTimeout(() => this.connectSSE(), this.reconnectDelay);
            this.reconnectDelay = Math.min(this.reconnectDelay * 2, this.maxReconnectDelay);
        };
    }

    /** Called by HealthPoller to update system float */
    updateSystemStatus(health) {
        const hbEl = document.getElementById('sys-heartbeat-status');
        const countdownEl = document.getElementById('sys-heartbeat-countdown');
        const memEl = document.getElementById('sys-memory-status');
        const skillsEl = document.getElementById('sys-skills-status');
        const mcpEl = document.getElementById('sys-mcp-status');

        // ── Heartbeat status ──
        if (hbEl && health.heartbeat) {
            const status = health.heartbeat.running ? 'running' : 'stopped';
            hbEl.textContent = `${status} · ${health.heartbeat.fireCount} fires`;
            hbEl.className = `system-float__value ${health.heartbeat.running ? 'system-float__value--ok' : ''}`;
        }

        // ── Heartbeat countdown timer ──
        if (health.heartbeat && health.heartbeat.running) {
            this._heartbeatLastFire = health.heartbeat.lastFireTime || Date.now();
            this._heartbeatIntervalMs = health.heartbeat.intervalMs || 300000;
            if (!this._heartbeatCountdownTimer) {
                this._heartbeatCountdownTimer = setInterval(() => {
                    this._updateCountdown();
                }, 1000);
            }
        } else {
            // Heartbeat stopped — clear countdown
            if (this._heartbeatCountdownTimer) {
                clearInterval(this._heartbeatCountdownTimer);
                this._heartbeatCountdownTimer = null;
            }
            if (countdownEl) {
                countdownEl.textContent = '—';
                countdownEl.className = 'system-float__value system-float__countdown';
            }
        }

        // ── Memory (3-tier: working, episodic, semantic) ──
        if (memEl) {
            // Memory data comes from SSE context:loaded events
            const totalMemory = Object.values(this.agentContext).reduce(
                (sum, ctx) => sum + (ctx.memoryResults || 0), 0
            );
            memEl.textContent = totalMemory > 0 ? `${totalMemory} results` : 'idle';
            memEl.className = `system-float__value ${totalMemory > 0 ? 'system-float__value--ok' : ''}`;
        }

        // ── Skills ──
        if (skillsEl) {
            skillsEl.textContent = `${health.skills || '?'} registered`;
            skillsEl.className = 'system-float__value system-float__value--ok';
        }

        // ── MCP ──
        if (mcpEl) {
            const count = health.mcpServers || 0;
            mcpEl.textContent = `${count} server${count !== 1 ? 's' : ''}`;
            mcpEl.className = 'system-float__value system-float__value--ok';
        }

        // ── RAG ──
        const ragEl = document.getElementById('sys-rag-status');
        if (ragEl) {
            const totalChunks = Object.values(this.agentContext).reduce(
                (sum, ctx) => sum + (ctx.ragChunks || 0), 0
            );
            ragEl.textContent = totalChunks > 0 ? `${totalChunks} chunks` : 'no docs';
            ragEl.className = `system-float__value ${totalChunks > 0 ? 'system-float__value--ok' : ''}`;
        }
        // Also refresh file names in heartbeat
        this._refreshHeartbeatRAG();
        this._refreshTaskCount();
    }

    _refreshTaskCount() {
        fetch(`${API_BASE}/api/tasks/registry`).then(r => r.json()).then(data => {
            const tasksEl = document.getElementById('sys-tasks-status');
            const count = data.count || 0;
            if (tasksEl) {
                tasksEl.textContent = `${count} trained`;
                tasksEl.className = 'system-float__value system-float__value--ok';
            }
        }).catch(() => { });
    }

    _refreshHeartbeatRAG() {
        fetch(`${API_BASE}/api/rag/files`).then(r => r.json()).then(data => {
            const ragEl = document.getElementById('sys-rag-status');
            const files = data.files || [];
            if (ragEl && files.length > 0) {
                const names = files.map(f => f.filename).slice(0, 3);
                const extra = files.length > 3 ? ` +${files.length - 3}` : '';
                ragEl.textContent = names.join(', ') + extra;
                ragEl.title = files.map(f => f.filename).join('\n');
                ragEl.className = 'system-float__value system-float__value--ok';
            }
        }).catch(() => { });
    }

    /** Update the countdown display every second */
    _updateCountdown() {
        const countdownEl = document.getElementById('sys-heartbeat-countdown');
        if (!countdownEl || !this._heartbeatLastFire || !this._heartbeatIntervalMs) return;

        const nextFire = this._heartbeatLastFire + this._heartbeatIntervalMs;
        const remaining = Math.max(0, nextFire - Date.now());
        const totalSec = Math.ceil(remaining / 1000);
        const min = Math.floor(totalSec / 60);
        const sec = totalSec % 60;

        if (remaining <= 0) {
            countdownEl.textContent = 'firing…';
            countdownEl.className = 'system-float__value system-float__countdown system-float__countdown--imminent';
        } else if (totalSec <= 30) {
            countdownEl.textContent = `${min}:${sec.toString().padStart(2, '0')}`;
            countdownEl.className = 'system-float__value system-float__countdown system-float__countdown--imminent';
        } else {
            countdownEl.textContent = `${min}:${sec.toString().padStart(2, '0')}`;
            countdownEl.className = 'system-float__value system-float__countdown';
        }
    }
}

// ═══════════════════════════════════════════════════════════
// Bootstrap
// ═══════════════════════════════════════════════════════════
// ═══════════════════════════════════════════════════════════
// Widget Manager — Agent-driven panel widgets
// ═══════════════════════════════════════════════════════════

class WidgetManager {
    constructor() {
        this.contentEl = document.getElementById('canvas-panel-content');
        this.panelDropdown = document.getElementById('canvas-panel-view-select');
        this.widgets = [];
        this._widgetCounter = 0;
        this._activeView = 'all';
        this._showEmptyState();

        // Wire dropdown for filtering
        if (this.panelDropdown) {
            this.panelDropdown.addEventListener('change', () => {
                this._activeView = this.panelDropdown.value;
                this._filterWidgetsByType(this._activeView);
            });
        }
    }

    /** Push a new widget into the panel and auto-open it */
    pushWidget(type, data, onComplete, options = {}) {
        this._hideEmptyState();
        const key = options.key || null;

        if (key) {
            this.removeWidgetByKey(key);
        }

        const id = `widget-${++this._widgetCounter}`;
        let html = '';

        switch (type) {
            case 'ideation-question':
                html = this._renderIdeationWidget(id, data);
                break;
            case 'planning-tracker':
                html = this._renderPlanningWidget(id, data);
                break;
            case 'reviewer-auth':
                html = this._renderReviewerAuthWidget(id, data);
                break;
            case 'reviewer-walkthrough':
                html = this._renderWalkthroughWidget(id, data);
                break;
            default:
                console.warn(`[WidgetManager] Unknown widget type: ${type}`);
                return null;
        }

        const wrapper = document.createElement('div');
        wrapper.innerHTML = html;
        const widgetEl = wrapper.firstElementChild;
        this.contentEl.prepend(widgetEl);

        const widget = { id, key, type, data, el: widgetEl, onComplete };
        this.widgets.push(widget);

        // Wire up interactivity
        this._wireWidget(widget);

        // Update panel header
        this._updatePanelHeader(type);

        // Auto-open the panel
        if (options.autoOpen !== false && window.openCanvasPanel) window.openCanvasPanel();

        return id;
    }

    getWidgetByKey(key) {
        return this.widgets.find((widget) => widget.key === key) || null;
    }

    removeWidget(id) {
        const idx = this.widgets.findIndex(w => w.id === id);
        if (idx === -1) return;
        const widget = this.widgets[idx];
        widget.el.remove();
        this.widgets.splice(idx, 1);
        if (this.widgets.length === 0) this._showEmptyState();
    }

    removeWidgetByKey(key) {
        const widget = this.getWidgetByKey(key);
        if (widget) this.removeWidget(widget.id);
    }

    clearWidgets() {
        this.widgets.forEach(w => w.el.remove());
        this.widgets = [];
        this._showEmptyState();
    }

    _showEmptyState() {
        if (!this.contentEl) return;
        if (!this.contentEl.querySelector('.panel-empty')) {
            this.contentEl.innerHTML = `
                <div class="panel-empty">
                    <div class="panel-empty__icon">📋</div>
                    <div class="panel-empty__text">No active widgets</div>
                </div>
            `;
        }
    }

    _hideEmptyState() {
        const empty = this.contentEl?.querySelector('.panel-empty');
        if (empty) empty.remove();
    }

    _updatePanelHeader(type) {
        if (!this.panelDropdown) return;
        // Auto-select the dropdown to match the widget type
        const option = this.panelDropdown.querySelector(`option[value="${type}"]`);
        if (option) {
            this.panelDropdown.value = type;
            this._activeView = type;
            this._filterWidgetsByType(type);
        }
    }

    _filterWidgetsByType(type) {
        this.widgets.forEach(w => {
            if (type === 'all' || w.type === type) {
                w.el.style.display = '';
            } else {
                w.el.style.display = 'none';
            }
        });
    }

    _timestamp() {
        return new Date().toLocaleTimeString('en-US', { hour12: false, hour: '2-digit', minute: '2-digit' });
    }

    // ── Ideation Widget: Multi-choice questions one by one ──

    _renderIdeationQuestionBody(questions, idx) {
        const q = questions[idx];
        const progressText = questions.length > 1 ? `Question ${idx + 1} of ${questions.length}` : '';
        const isLastQuestion = idx >= questions.length - 1;

        const optionsHtml = (q.options || []).map((opt, i) => {
            const normalizedOpt = normalizeWidgetOption(opt);
            return `
            <div class="widget-option" data-index="${i}">
                <div class="widget-option__radio"></div>
                <div class="widget-option__text">
                    <span class="widget-option__label">${escapeHtml(normalizedOpt.label)}</span>
                    ${normalizedOpt.description ? `<span class="widget-option__meta">${escapeHtml(normalizedOpt.description)}</span>` : ''}
                </div>
            </div>
            `;
        }).join('');

        return `
            ${progressText ? `<div class="widget-question__progress">${progressText}</div>` : ''}
            <div class="widget-question__text">${escapeHtml(q.question)}</div>
            <div class="widget-options">${optionsHtml}
                <div class="widget-option widget-option--write" data-index="__write">
                    <div class="widget-option__radio"></div>
                    <span class="widget-option__label">✏️ Write your own answer</span>
                </div>
            </div>
            <div class="widget-write-input">
                <textarea placeholder="Type your answer…"></textarea>
            </div>
            <div class="widget-submit">
                <button type="button" class="widget-submit__back" ${idx === 0 ? 'hidden' : ''}>Back</button>
                <button type="button" class="widget-submit__btn">${isLastQuestion ? 'Submit' : 'Next'}</button>
            </div>
        `;
    }

    _renderIdeationWidget(id, data) {
        const questions = Array.isArray(data.questions)
            ? data.questions
            : [{ question: data.question || data.reason || 'Question', options: data.options || [] }];

        return `
            <div class="panel-widget panel-widget--ideation" id="${id}" data-current-q="0" data-total-q="${questions.length}">
                <div class="panel-widget__header">
                    <div class="panel-widget__agent">
                        <div class="panel-widget__agent-dot" style="background:#a855f7;box-shadow:0 0 6px rgba(168,85,247,0.4)"></div>
                        <span style="color:#a855f7">Ideation Agent</span>
                    </div>
                    <span class="panel-widget__timestamp">${this._timestamp()}</span>
                </div>
                <div class="panel-widget__body">
                    ${this._renderIdeationQuestionBody(questions, 0)}
                </div>
            </div>
        `;
    }

    _wireIdeationWidget(widget) {
        const el = widget.el;
        const allQuestions = Array.isArray(widget.data.questions)
            ? widget.data.questions
            : [{ question: widget.data.question || widget.data.reason || 'Question', options: widget.data.options || [] }];
        if (!Array.isArray(widget.answers) || widget.answers.length !== allQuestions.length) {
            widget.answers = new Array(allQuestions.length).fill('');
        }
        if (!Array.isArray(widget.answerDrafts) || widget.answerDrafts.length !== allQuestions.length) {
            widget.answerDrafts = new Array(allQuestions.length).fill(null);
        }
        const answers = widget.answers;
        const answerDrafts = widget.answerDrafts;

        const wireCurrentQuestion = () => {
            const currentQ = parseInt(el.dataset.currentQ || '0', 10);
            const currentQuestion = allQuestions[currentQ];
            const options = el.querySelectorAll('.widget-option');
            const submitBtn = el.querySelector('.widget-submit__btn');
            const backBtn = el.querySelector('.widget-submit__back');
            const writeInput = el.querySelector('.widget-write-input');
            const writeTextarea = writeInput?.querySelector('textarea');
            let selected = null;

            const updateSubmitState = () => {
                const writeValue = writeTextarea?.value.trim() || '';
                const isEnabled = selected === '__write' ? Boolean(writeValue) : selected !== null;
                submitBtn?.classList.toggle('widget-submit__btn--enabled', isEnabled);
            };

            const selectOption = (index) => {
                selected = index;
                options.forEach(o => o.classList.toggle('widget-option--selected', o.dataset.index === index));
                if (selected === '__write') {
                    writeInput?.classList.add('widget-write-input--visible');
                } else {
                    writeInput?.classList.remove('widget-write-input--visible');
                }
                updateSubmitState();
            };

            const persistDraft = () => {
                if (selected === '__write') {
                    answerDrafts[currentQ] = {
                        mode: 'write',
                        value: writeTextarea?.value || answers[currentQ] || '',
                    };
                    return;
                }
                if (selected !== null) {
                    const optionIndex = parseInt(selected, 10);
                    if (!Number.isNaN(optionIndex) && currentQuestion?.options?.[optionIndex]) {
                        answerDrafts[currentQ] = {
                            mode: 'option',
                            index: optionIndex,
                            value: getWidgetOptionLabel(currentQuestion.options[optionIndex]),
                        };
                    }
                }
            };

            const restoreDraft = () => {
                const draft = answerDrafts[currentQ];
                if (draft?.mode === 'write') {
                    if (writeTextarea) writeTextarea.value = draft.value || '';
                    selectOption('__write');
                    return;
                }
                if (draft?.mode === 'option' && Number.isInteger(draft.index) && currentQuestion?.options?.[draft.index]) {
                    selectOption(String(draft.index));
                    return;
                }

                const existingAnswer = answers[currentQ] || '';
                if (!existingAnswer) {
                    updateSubmitState();
                    return;
                }

                const matchedIndex = (currentQuestion?.options || []).findIndex((option) => (
                    getWidgetOptionLabel(option) === existingAnswer
                ));
                if (matchedIndex >= 0) {
                    answerDrafts[currentQ] = {
                        mode: 'option',
                        index: matchedIndex,
                        value: existingAnswer,
                    };
                    selectOption(String(matchedIndex));
                    return;
                }

                if (writeTextarea) writeTextarea.value = existingAnswer;
                answerDrafts[currentQ] = {
                    mode: 'write',
                    value: existingAnswer,
                };
                selectOption('__write');
            };

            options.forEach(opt => {
                opt.addEventListener('click', () => {
                    selectOption(opt.dataset.index);
                    if (selected === '__write') {
                        writeTextarea?.focus();
                    }
                });
            });

            // Enable submit when write-your-own has text
            writeTextarea?.addEventListener('input', () => {
                if (selected === '__write') {
                    answerDrafts[currentQ] = {
                        mode: 'write',
                        value: writeTextarea.value,
                    };
                }
                updateSubmitState();
            });

            backBtn?.addEventListener('click', () => {
                if (currentQ <= 0) return;
                persistDraft();
                el.dataset.currentQ = currentQ - 1;
                this._renderNextQuestion(el, allQuestions, currentQ - 1);
            });

            submitBtn.addEventListener('click', async () => {
                if (!submitBtn.classList.contains('widget-submit__btn--enabled')) return;

                let answer;
                if (selected === '__write') {
                    answer = writeTextarea?.value.trim() || '';
                    if (!answer) return;
                    answerDrafts[currentQ] = {
                        mode: 'write',
                        value: answer,
                    };
                } else {
                    const selectedIndex = parseInt(selected, 10);
                    answer = getWidgetOptionLabel(allQuestions[currentQ].options[selectedIndex]);
                    answerDrafts[currentQ] = {
                        mode: 'option',
                        index: selectedIndex,
                        value: answer,
                    };
                }

                answers[currentQ] = answer;
                const nextQ = currentQ + 1;

                if (nextQ < allQuestions.length) {
                    // Advance to next question
                    el.dataset.currentQ = nextQ;
                    this._renderNextQuestion(el, allQuestions, nextQ);
                } else {
                    // All done
                    el.classList.add('panel-widget--completed');
                    if (widget.onComplete) {
                        await widget.onComplete([...answers]);
                    }
                }
            });

            restoreDraft();
        };

        wireCurrentQuestion();
    }

    _renderNextQuestion(el, questions, idx) {
        const body = el.querySelector('.panel-widget__body');
        if (!body) return;
        body.innerHTML = this._renderIdeationQuestionBody(questions, idx);

        // Re-wire for the new question
        const widget = this.widgets.find(w => w.el === el);
        if (widget) this._wireIdeationWidget(widget);
    }

    // ── Planning Widget ──

    _renderPlanningWidget(id, data) {
        const { title, steps = [], status = 'draft', summary } = data;
        const statusLabel = { draft: 'Draft', approved: 'Approved', executing: 'Executing', completed: 'Completed', failed: 'Failed' };
        const statusBadge = `<span class="widget-plan__status-badge widget-plan__status-badge--${status}">${statusLabel[status] || status}</span>`;

        // Group steps: detect parallel groups via executionGroup or dependencies
        const stepsHtml = steps.map((step, i) => {
            const stepStatus = step.status || 'pending';
            const statusClass = `widget-plan__task--${stepStatus}`;
            let dotContent = '';
            if (stepStatus === 'done') dotContent = '✓';
            else if (stepStatus === 'active') dotContent = '◉';
            else if (stepStatus === 'failed') dotContent = '✗';
            else dotContent = `${i + 1}`;

            // Skills chips
            const skillsHtml = (step.requiredSkills || []).map(s =>
                `<span class="widget-plan__skill-chip">${escapeHtml(s)}</span>`
            ).join('');

            // Tools chips
            const toolsHtml = (step.requiredTools || []).map(t =>
                `<span class="widget-plan__tool-chip">${escapeHtml(t)}</span>`
            ).join('');

            const chipsHtml = (skillsHtml || toolsHtml) ? `<div class="widget-plan__task-chips">${skillsHtml}${toolsHtml}</div>` : '';

            // Parallel indicator
            const isParallel = step.executionGroup && i > 0 && steps[i - 1]?.executionGroup === step.executionGroup;
            const startsParallel = step.executionGroup && (i === 0 || steps[i - 1]?.executionGroup !== step.executionGroup);
            const endsParallel = step.executionGroup && (i === steps.length - 1 || steps[i + 1]?.executionGroup !== step.executionGroup);

            let parallelStart = '';
            let parallelEnd = '';
            if (startsParallel) parallelStart = `<div class="widget-plan__parallel-label">⑂ parallel</div><div class="widget-plan__parallel-group">`;
            if (endsParallel) parallelEnd = `</div>`;

            // Connector: sequential line between cards (skip if inside same parallel group)
            const connector = (i > 0 && !isParallel) ? '<div class="widget-plan__connector"></div>' : '';

            // Sub-steps (collapsible if > 2)
            const subs = step.subSteps || [];
            let subStepsHtml = '';
            if (subs.length > 0) {
                const subItems = subs.map(s => `<li>${escapeHtml(s)}</li>`).join('');
                const collapsible = subs.length > 2;
                subStepsHtml = `<div class="widget-plan__substeps${collapsible ? ' widget-plan__substeps--collapsed' : ''}">
                    <ul>${subItems}</ul>
                    ${collapsible ? '<button class="widget-plan__substeps-toggle">Show ' + subs.length + ' sub-steps ▸</button>' : ''}
                </div>`;
            }

            return `${connector}${parallelStart}
                <div class="widget-plan__task-card ${statusClass}" data-step-index="${i}">
                    <div class="widget-plan__task-dot">${dotContent}</div>
                    <div class="widget-plan__task-body">
                        <div class="widget-plan__task-name">${escapeHtml(step.taskName || step.title || 'Task')}</div>
                        ${step.description ? `<div class="widget-plan__task-desc">${escapeHtml(step.description)}</div>` : ''}
                        ${chipsHtml}
                        ${subStepsHtml}
                    </div>
                </div>
            ${parallelEnd}`;
        }).join('');

        const acceptFooter = status === 'draft' ? `
            <div class="widget-plan__actions">
                <button class="widget-plan__accept-btn">✅ Accept Plan</button>
                <div class="widget-plan__comment-row">
                    <textarea class="widget-plan__comment-input" placeholder="💬 Add comments to iterate..." rows="2"></textarea>
                    <button class="widget-plan__comment-send">Send</button>
                </div>
            </div>
        ` : (status === 'approved' ? `<div class="widget-plan__accepted-badge">✓ Plan Accepted</div>` : '');

        return `
            <div class="panel-widget panel-widget--planning" id="${id}" data-widget-type="planning-tracker">
                <div class="panel-widget__header">
                    <div class="panel-widget__agent">
                        <div class="panel-widget__agent-dot" style="background:#10b981;box-shadow:0 0 6px rgba(16,185,129,0.4)"></div>
                        <span style="color:#10b981">Planning Agent</span>
                    </div>
                    ${statusBadge}
                    <span class="panel-widget__timestamp">${this._timestamp()}</span>
                </div>
                <div class="panel-widget__body">
                    <div class="widget-plan__title">${escapeHtml(title)}</div>
                    ${summary ? `<div class="widget-plan__summary">${escapeHtml(summary)}</div>` : ''}
                    <div class="widget-plan__pipeline">${stepsHtml}</div>
                    ${acceptFooter}
                </div>
            </div>
        `;
    }

    /** Update a step's status in an existing planning widget */
    updatePlanStep(widgetId, stepIndex, newStatus) {
        const widget = this.widgets.find(w => w.id === widgetId);
        if (!widget) return;
        const cards = widget.el.querySelectorAll('.widget-plan__task-card');
        const card = cards[stepIndex];
        if (!card) return;

        card.className = `widget-plan__task-card widget-plan__task--${newStatus}`;
        const dot = card.querySelector('.widget-plan__task-dot');
        if (newStatus === 'done') dot.textContent = '✓';
        else if (newStatus === 'active') dot.textContent = '◉';
        else if (newStatus === 'failed') dot.textContent = '✗';
        else dot.textContent = `${stepIndex + 1}`;
    }

    // ── Wire Planning Widget ──

    _wirePlanningWidget(widget) {
        const el = widget.el;

        // Enrich with registry data (async, updates DOM after fetch)
        this._enrichPlanWithRegistry(widget);

        // Sub-step toggle buttons
        el.querySelectorAll('.widget-plan__substeps-toggle').forEach(btn => {
            btn.addEventListener('click', () => {
                const container = btn.closest('.widget-plan__substeps');
                if (!container) return;
                const collapsed = container.classList.toggle('widget-plan__substeps--collapsed');
                const count = container.querySelectorAll('li').length;
                btn.textContent = collapsed ? `Show ${count} sub-steps ▸` : 'Hide sub-steps ▾';
            });
        });

        // Accept button
        const acceptBtn = el.querySelector('.widget-plan__accept-btn');
        if (acceptBtn) {
            acceptBtn.addEventListener('click', async () => {
                acceptBtn.disabled = true;
                acceptBtn.textContent = '⏳ Accepting...';

                // Send acceptance message via chat
                const chat = window.__baseclaw?.chat;
                if (chat) {
                    await chat.sendProgrammatic('[Plan Accepted] The user has approved the plan. Proceed with execution.');
                }

                // Update UI to show accepted
                const actions = el.querySelector('.widget-plan__actions');
                if (actions) {
                    actions.innerHTML = '<div class="widget-plan__accepted-badge">✓ Plan Accepted</div>';
                }
            });
        }

        // Comment send button
        const commentSend = el.querySelector('.widget-plan__comment-send');
        const commentInput = el.querySelector('.widget-plan__comment-input');
        if (commentSend && commentInput) {
            const sendComment = async () => {
                const text = commentInput.value.trim();
                if (!text) return;

                commentSend.disabled = true;
                commentSend.textContent = '⏳';

                // Clear the current draft plan immediately so feedback leads to a
                // fresh replanning cycle instead of leaving stale steps on screen.
                this.removeWidgetByKey(widget.key || 'planning-current');

                const chat = window.__baseclaw?.chat;
                if (chat) {
                    await chat.sendProgrammatic(`[Plan Feedback] The user has comments on the plan: ${text}`);
                }
            };

            commentSend.addEventListener('click', sendComment);
            commentInput.addEventListener('keydown', (e) => {
                if (e.key === 'Enter' && !e.shiftKey) {
                    e.preventDefault();
                    sendComment();
                }
            });
        }
    }

    /** Fetch the task registry and enrich plan steps with registered task data */
    async _enrichPlanWithRegistry(widget) {
        try {
            const res = await fetch(`${API_BASE}/api/tasks/registry`);
            if (!res.ok) return;
            const { tasks } = await res.json();
            if (!Array.isArray(tasks) || tasks.length === 0) return;

            // Build lookup maps: by id and by normalized name
            const byId = new Map();
            const byName = new Map();
            for (const t of tasks) {
                byId.set(t.id, t);
                byName.set(t.name.toLowerCase().trim(), t);
            }

            // For each task card, try to match to a registered task
            const cards = widget.el.querySelectorAll('.widget-plan__task-card');
            const steps = widget.data?.steps || [];

            cards.forEach((card, i) => {
                const step = steps[i];
                if (!step) return;

                // Try to match by taskId first, then by name
                let registeredTask = null;
                if (step.taskId) registeredTask = byId.get(step.taskId);
                if (!registeredTask && step.taskName) {
                    registeredTask = byName.get(step.taskName.toLowerCase().trim());
                }
                // Fuzzy: try partial matching
                if (!registeredTask) {
                    const stepName = (step.taskName || step.title || '').toLowerCase();
                    for (const [name, t] of byName) {
                        if (stepName.includes(name) || name.includes(stepName)) {
                            registeredTask = t;
                            break;
                        }
                    }
                }

                const chipsEl = card.querySelector('.widget-plan__task-chips');

                if (registeredTask) {
                    // Replace chips with registered task's skills/tools
                    const skillsHtml = (registeredTask.requiredSkills || []).map(s =>
                        `<span class="widget-plan__skill-chip">${escapeHtml(s)}</span>`
                    ).join('');
                    const toolsHtml = (registeredTask.requiredTools || []).map(t =>
                        `<span class="widget-plan__tool-chip">${escapeHtml(t)}</span>`
                    ).join('');

                    if (chipsEl) {
                        chipsEl.innerHTML = skillsHtml + toolsHtml;
                    } else if (skillsHtml || toolsHtml) {
                        const newChips = document.createElement('div');
                        newChips.className = 'widget-plan__task-chips';
                        newChips.innerHTML = skillsHtml + toolsHtml;
                        card.querySelector('.widget-plan__task-body')?.appendChild(newChips);
                    }

                    // Update task name to match registered name
                    const nameEl = card.querySelector('.widget-plan__task-name');
                    if (nameEl) nameEl.textContent = registeredTask.name;
                } else {
                    // Mark as unregistered task
                    if (chipsEl) {
                        chipsEl.innerHTML = '<span class="widget-plan__warn-chip">⚠ unregistered task</span>';
                    } else {
                        const warnChips = document.createElement('div');
                        warnChips.className = 'widget-plan__task-chips';
                        warnChips.innerHTML = '<span class="widget-plan__warn-chip">⚠ unregistered task</span>';
                        card.querySelector('.widget-plan__task-body')?.appendChild(warnChips);
                    }
                }
            });
        } catch (err) {
            console.warn('[WidgetManager] Failed to enrich plan with registry:', err);
        }
    }

    // ── Reviewer Auth Widget ──

    _renderReviewerAuthWidget(id, data) {
        const { reason, question, options } = data;

        // If there are options, render as multi-choice (like ideation)
        if (options && options.length > 0) {
            const optionsHtml = options.map((opt, i) => {
                const normalizedOpt = normalizeWidgetOption(opt);
                return `
                <div class="widget-option" data-index="${i}">
                    <div class="widget-option__radio"></div>
                    <div class="widget-option__text">
                        <span class="widget-option__label">${escapeHtml(normalizedOpt.label)}</span>
                        ${normalizedOpt.description ? `<span class="widget-option__meta">${escapeHtml(normalizedOpt.description)}</span>` : ''}
                    </div>
                </div>
                `;
            }).join('');

            return `
                <div class="panel-widget panel-widget--reviewer" id="${id}" data-subtype="question">
                    <div class="panel-widget__header">
                        <div class="panel-widget__agent">
                            <div class="panel-widget__agent-dot" style="background:#ef4444;box-shadow:0 0 6px rgba(239,68,68,0.4)"></div>
                            <span style="color:#ef4444">Reviewer Agent</span>
                        </div>
                        <span class="panel-widget__timestamp">${this._timestamp()}</span>
                    </div>
                    <div class="panel-widget__body">
                        <div class="widget-question__text">${escapeHtml(question || reason)}</div>
                        <div class="widget-options">${optionsHtml}
                            <div class="widget-option widget-option--write" data-index="__write">
                                <div class="widget-option__radio"></div>
                                <span class="widget-option__label">✏️ Write your own answer</span>
                            </div>
                        </div>
                        <div class="widget-write-input">
                            <textarea placeholder="Type your answer…"></textarea>
                        </div>
                        <div class="widget-submit">
                            <button class="widget-submit__btn">Submit</button>
                        </div>
                    </div>
                </div>
            `;
        }

        // Default: authorize/reject card
        return `
            <div class="panel-widget panel-widget--reviewer" id="${id}" data-subtype="auth">
                <div class="panel-widget__header">
                    <div class="panel-widget__agent">
                        <div class="panel-widget__agent-dot" style="background:#ef4444;box-shadow:0 0 6px rgba(239,68,68,0.4)"></div>
                        <span style="color:#ef4444">Reviewer Agent</span>
                    </div>
                    <span class="panel-widget__timestamp">${this._timestamp()}</span>
                </div>
                <div class="panel-widget__body">
                    <div class="widget-auth__reason">⚠️ ${escapeHtml(reason)}</div>
                    <div class="widget-auth__actions">
                        <button class="widget-auth__btn widget-auth__btn--approve" data-action="approve">✓ Approve</button>
                        <button class="widget-auth__btn widget-auth__btn--reject" data-action="reject">✕ Reject</button>
                        <button class="widget-auth__btn widget-auth__btn--feedback" data-action="feedback">💬 Feedback</button>
                    </div>
                    <div class="widget-auth__feedback">
                        <textarea placeholder="Write your feedback…"></textarea>
                        <div class="widget-auth__feedback-submit">
                            <button>Send Feedback</button>
                        </div>
                    </div>
                </div>
            </div>
        `;
    }

    _wireReviewerAuthWidget(widget) {
        const el = widget.el;
        const subtype = el.dataset.subtype;

        if (subtype === 'question') {
            // Same interaction as ideation — reuse wiring
            this._wireIdeationWidget(widget);
            return;
        }

        // Auth subtype: approve/reject/feedback
        const buttons = el.querySelectorAll('.widget-auth__btn');
        const feedbackEl = el.querySelector('.widget-auth__feedback');
        const feedbackTextarea = feedbackEl?.querySelector('textarea');
        const feedbackSubmitBtn = feedbackEl?.querySelector('button');

        buttons.forEach(btn => {
            btn.addEventListener('click', () => {
                const action = btn.dataset.action;

                if (action === 'feedback') {
                    feedbackEl?.classList.add('widget-auth__feedback--visible');
                    feedbackTextarea?.focus();
                    return;
                }

                el.classList.add('panel-widget--completed');
                if (widget.onComplete) widget.onComplete({ action, feedback: null });
            });
        });

        feedbackSubmitBtn?.addEventListener('click', () => {
            const text = feedbackTextarea?.value.trim();
            if (!text) return;
            el.classList.add('panel-widget--completed');
            if (widget.onComplete) widget.onComplete({ action: 'feedback', feedback: text });
        });
    }

    // ── Reviewer Walkthrough Widget ──

    _renderWalkthroughWidget(id, data) {
        const { summary, sections } = data; // [{title, content, status: 'success'|'warning'|'error'}]

        const sectionsHtml = sections.map((sec, i) => `
            <div class="widget-walkthrough__section" data-section="${i}">
                <div class="widget-walkthrough__section-header">
                    <span class="widget-walkthrough__section-title">
                        ${escapeHtml(sec.title)}
                    </span>
                    <div style="display:flex;align-items:center;gap:6px;">
                        ${sec.status ? `<span class="widget-walkthrough__section-status widget-walkthrough__section-status--${sec.status}">${sec.status}</span>` : ''}
                        <span class="widget-walkthrough__section-toggle">▶</span>
                    </div>
                </div>
                <div class="widget-walkthrough__section-body">${formatMarkdown(sec.content)}</div>
            </div>
        `).join('');

        return `
            <div class="panel-widget panel-widget--reviewer" id="${id}">
                <div class="panel-widget__header">
                    <div class="panel-widget__agent">
                        <div class="panel-widget__agent-dot" style="background:#ef4444;box-shadow:0 0 6px rgba(239,68,68,0.4)"></div>
                        <span style="color:#ef4444">Reviewer Agent</span>
                    </div>
                    <span class="panel-widget__timestamp">${this._timestamp()}</span>
                </div>
                <div class="panel-widget__body">
                    <div class="widget-walkthrough__summary">${escapeHtml(summary)}</div>
                    <div class="widget-walkthrough__sections">${sectionsHtml}</div>
                </div>
            </div>
        `;
    }

    _wireWalkthroughWidget(widget) {
        const sections = widget.el.querySelectorAll('.widget-walkthrough__section-header');
        sections.forEach(header => {
            header.addEventListener('click', () => {
                header.parentElement.classList.toggle('widget-walkthrough__section--expanded');
            });
        });
    }

    // ── Wire dispatcher ──

    _wireWidget(widget) {
        switch (widget.type) {
            case 'ideation-question':
                this._wireIdeationWidget(widget);
                break;
            case 'planning-tracker':
                this._wirePlanningWidget(widget);
                break;
            case 'reviewer-auth':
                this._wireReviewerAuthWidget(widget);
                break;
            case 'reviewer-walkthrough':
                this._wireWalkthroughWidget(widget);
                break;
        }
    }
}

// ── Demo functions for testing widgets ──
function demoIdeationWidget() {
    if (!window.__widgetManager) return;
    window.__widgetManager.pushWidget('ideation-question', {
        questions: [
            {
                question: 'What is the primary goal of your project?',
                options: [
                    'Build a new product from scratch',
                    'Improve an existing product',
                    'Automate a workflow',
                    'Research and prototype',
                ],
            },
            {
                question: 'Who is your target audience?',
                options: [
                    'Developers / Engineers',
                    'Business users / Managers',
                    'End consumers',
                    'Internal team',
                ],
            },
            {
                question: 'What is your timeline?',
                options: [
                    'This week',
                    '2-4 weeks',
                    '1-3 months',
                    'No fixed deadline',
                ],
            },
        ],
    }, (answers) => {
        console.log('[Demo] Ideation answers:', answers);
    });
}

function demoPlanningWidget() {
    if (!window.__widgetManager) return;
    const wId = window.__widgetManager.pushWidget('planning-tracker', {
        title: 'Implementation Plan: User Authentication',
        steps: [
            { title: 'Design database schema', description: 'Define user table, sessions, and OAuth providers', status: 'done' },
            { title: 'Implement auth endpoints', description: 'Login, register, logout, refresh token', status: 'active' },
            { title: 'Add middleware guards', description: 'Protect routes with JWT validation', status: 'pending' },
            { title: 'Write integration tests', description: 'Test all auth flows end-to-end', status: 'pending' },
        ],
    });
    console.log('[Demo] Planning widget ID:', wId);
}

function demoReviewerAuthWidget() {
    if (!window.__widgetManager) return;
    window.__widgetManager.pushWidget('reviewer-auth', {
        reason: 'The execution agent wants to deploy to production. This will affect live users. Please review and authorize.',
    }, (result) => {
        console.log('[Demo] Reviewer auth result:', result);
    });
}

function demoReviewerQuestionWidget() {
    if (!window.__widgetManager) return;
    window.__widgetManager.pushWidget('reviewer-auth', {
        question: 'The plan has some risk areas. How should we proceed?',
        options: [
            'Proceed as planned',
            'Add more error handling first',
            'Scale down to MVP scope',
            'Schedule a deeper review',
        ],
    }, (answers) => {
        console.log('[Demo] Reviewer question answers:', answers);
    });
}

function demoReviewerWalkthroughWidget() {
    if (!window.__widgetManager) return;
    window.__widgetManager.pushWidget('reviewer-walkthrough', {
        summary: 'Execution completed: 3 tasks processed, 2 successful, 1 warning.',
        sections: [
            { title: '1. Database Migration', content: 'Created users table with 5 columns. Added indexes on email and created_at. Migration completed in 240ms.', status: 'success' },
            { title: '2. API Endpoints', content: 'Implemented 4 endpoints: POST /auth/login, POST /auth/register, POST /auth/logout, POST /auth/refresh. All passing validation tests.', status: 'success' },
            { title: '3. Rate Limiting', content: 'Rate limiter configured but Redis connection timed out during test. Falling back to in-memory store. May not persist across restarts.', status: 'warning' },
        ],
    });
}

document.addEventListener('DOMContentLoaded', () => {
    refreshBranchBadge();
    setInterval(() => refreshBranchBadge(), 15_000);

    const flowViz = new AgentFlowVisualizer('canvas-area');
    const chat = new ChatManager(flowViz);
    const voiceRecorder = new VoiceRecorder(chat, flowViz);
    const fileAttacher = new FileAttacher(chat);
    const liveCall = new LiveCallManager(chat, flowViz);
    const hitlPanel = new HITLPanel();
    const healthPoller = new HealthPoller();
    const nodeInspector = new NodeInspector();
    const canvasDrawer = new CanvasDrawer();
    const inspector = new InspectorManager(flowViz);

    // Wire CanvasDrawer into flowViz for node click handlers
    flowViz.canvasDrawer = canvasDrawer;

    // ── Chat sidebar resize handle ──
    const chatSidebar = document.querySelector('.chat-sidebar');
    const resizeHandle = document.getElementById('chat-resize-handle');
    if (resizeHandle && chatSidebar) {
        let isResizing = false;
        resizeHandle.addEventListener('mousedown', (e) => {
            isResizing = true;
            document.body.style.cursor = 'col-resize';
            document.body.style.userSelect = 'none';
            e.preventDefault();
        });
        document.addEventListener('mousemove', (e) => {
            if (!isResizing) return;
            const newWidth = e.clientX;
            if (newWidth >= 200 && newWidth <= 600) {
                chatSidebar.style.width = `${newWidth}px`;
                flowViz.layoutNodes();
            }
        });
        document.addEventListener('mouseup', () => {
            if (isResizing) {
                isResizing = false;
                document.body.style.cursor = '';
                document.body.style.userSelect = '';
            }
        });
    }

    // Wire CanvasDrawer into InspectorManager for live SSE updates
    inspector.canvasDrawer = canvasDrawer;

    // Activate inspector immediately
    inspector.activate();

    // Hook health updates into system float
    const origPoll = healthPoller.poll.bind(healthPoller);
    healthPoller.poll = async function () {
        await origPoll();
        // After standard poll, also update system float via inspector
        try {
            const res = await fetch(`${API_BASE}/health`);
            if (res.ok) inspector.updateSystemStatus(await res.json());
        } catch { /* ignore */ }
    };

    // ── System Inspector Modal ────────────────────────────────
    const systemModal = new SystemModal();

    // Wire heartbeat panel rows → modal
    document.querySelectorAll('[data-modal-section]').forEach(row => {
        row.addEventListener('click', () => {
            systemModal.open(row.dataset.modalSection);
        });
    });

    // ── Floating Canvas Panel ──────────────────────────────────
    const panelOverlay = document.getElementById('canvas-panel-overlay');
    const panelCloseBtn = document.getElementById('btn-panel-close');
    const panelOpenBtn = document.getElementById('btn-open-panel');

    function openCanvasPanel() {
        panelOverlay?.classList.add('canvas-panel-overlay--active');
        panelOpenBtn?.classList.add('chat-sidebar__panel-toggle--active');
    }

    function closeCanvasPanel() {
        panelOverlay?.classList.remove('canvas-panel-overlay--active');
        panelOpenBtn?.classList.remove('chat-sidebar__panel-toggle--active');
    }

    function toggleCanvasPanel() {
        if (panelOverlay?.classList.contains('canvas-panel-overlay--active')) {
            closeCanvasPanel();
        } else {
            openCanvasPanel();
        }
    }

    panelCloseBtn?.addEventListener('click', closeCanvasPanel);
    panelOpenBtn?.addEventListener('click', toggleCanvasPanel);

    // Close on backdrop click (clicking the dark area outside the panel)
    panelOverlay?.addEventListener('click', (e) => {
        if (e.target === panelOverlay) closeCanvasPanel();
    });

    // Close on Escape key
    document.addEventListener('keydown', (e) => {
        if (e.key === 'Escape' && panelOverlay?.classList.contains('canvas-panel-overlay--active')) {
            closeCanvasPanel();
        }
    });

    window.openCanvasPanel = openCanvasPanel;
    window.closeCanvasPanel = closeCanvasPanel;
    window.toggleCanvasPanel = toggleCanvasPanel;

    // ── Widget Manager ───────────────────────────────────────
    const widgetManager = new WidgetManager();
    window.__widgetManager = widgetManager;
    hitlPanel.poll();
    window.demoIdeationWidget = demoIdeationWidget;
    window.demoPlanningWidget = demoPlanningWidget;
    window.demoReviewerAuthWidget = demoReviewerAuthWidget;
    window.demoReviewerQuestionWidget = demoReviewerQuestionWidget;
    window.demoReviewerWalkthroughWidget = demoReviewerWalkthroughWidget;

    // ── Panel Tab Switching removed — tasks now in SystemModal ──

    // ── Branch Badge ───────────────────────────────────────────
    refreshBranchBadge();
    setInterval(() => refreshBranchBadge(), 15_000);

    // Expose for debugging
    window.__nodeInspector = nodeInspector;
    window.__baseclaw = { chat, voiceRecorder, fileAttacher, liveCall, hitlPanel, healthPoller, flowViz, nodeInspector, inspector, canvasDrawer, systemModal, widgetManager };
});

// ══════════════════════════════════════════════════════════════
// System Inspector Modal
// ══════════════════════════════════════════════════════════════

class SystemModal {
    constructor() {
        this.overlayEl = document.getElementById('system-modal-overlay');
        this.navEl = document.getElementById('sys-modal-nav');
        this.contentEl = document.getElementById('sys-modal-content');
        this.activeSection = 'skills';

        this.sections = [
            { id: 'heartbeat', icon: '💓', label: 'Heartbeat' },
            { id: 'skills', icon: '📦', label: 'Skills' },
            { id: 'mcps', icon: '🔌', label: 'MCPs' },
            { id: 'tasks', icon: '📋', label: 'Tasks' },
            { id: 'rag', icon: '📄', label: 'RAG Files' },
            { id: 'prefs', icon: '👤', label: 'User Preferences' },
            { id: 'episodic', icon: '📖', label: 'Episodic Memory' },
            { id: 'memory', icon: '🧠', label: 'Knowledge Memory' },
        ];

        // Close handlers
        document.getElementById('sys-modal-close')?.addEventListener('click', () => this.close());
        this.overlayEl?.addEventListener('click', (e) => {
            if (e.target === this.overlayEl) this.close();
        });
        document.addEventListener('keydown', (e) => {
            if (e.key === 'Escape' && this.overlayEl?.style.display !== 'none') this.close();
        });
    }

    open(section) {
        this.activeSection = section || 'skills';
        // Map 'memory' from heartbeat to 'episodic' as default memory tab
        if (this.activeSection === 'memory') this.activeSection = 'episodic';
        this.overlayEl.style.display = 'flex';
        this._renderNav();
        this._renderContent();
    }

    close() {
        this.overlayEl.style.display = 'none';
        if (this._heartbeatTimer) { clearInterval(this._heartbeatTimer); this._heartbeatTimer = null; }
    }

    _renderNav() {
        this.navEl.innerHTML = this.sections.map(s => `
            <div class="sys-modal__nav-item ${s.id === this.activeSection ? 'sys-modal__nav-item--active' : ''}"
                 data-nav-section="${s.id}">
                <span>${s.icon}</span>
                <span>${s.label}</span>
            </div>
        `).join('');

        this.navEl.querySelectorAll('[data-nav-section]').forEach(el => {
            el.addEventListener('click', () => {
                this.activeSection = el.dataset.navSection;
                this._renderNav();
                this._renderContent();
            });
        });
    }

    async _renderContent() {
        this.contentEl.innerHTML = '<div style="color:var(--text-muted);padding:20px;">Loading…</div>';
        try {
            switch (this.activeSection) {
                case 'heartbeat': await this._renderHeartbeat(); break;
                case 'skills': await this._renderSkills(); break;
                case 'mcps': await this._renderMCPs(); break;
                case 'tasks': await this._renderTasks(); break;
                case 'rag': await this._renderRAGFiles(); break;
                case 'prefs': await this._renderUserPreferences(); break;
                case 'episodic': await this._renderEpisodic(); break;
                case 'memory': await this._renderKnowledge(); break;
            }
        } catch (err) {
            this.contentEl.innerHTML = `<div style="color:#ef4444;padding:20px;">Error: ${err.message}</div>`;
        }
    }

    async _renderHeartbeat() {
        // Fetch heartbeat status + tasks in parallel
        const [healthRes, tasksRes] = await Promise.all([
            fetch(`${API_BASE}/health`).then(r => r.json()).catch(() => ({})),
            fetch(`${API_BASE}/tasks`).then(r => r.json()).catch(() => []),
        ]);

        const hb = healthRes.heartbeat || {};
        const tasks = Array.isArray(tasksRes) ? tasksRes : [];
        const executingTask = tasks.find(t => t.status === 'in_progress');
        const queuedTasks = tasks.filter(t => t.status === 'queued');
        const completedTasks = tasks.filter(t => t.status === 'completed');
        const failedTasks = tasks.filter(t => t.status === 'failed');

        // Countdown calc
        let countdownHtml = '<span style="color:var(--text-muted);">—</span>';
        const baseTime = hb.lastFireTime || hb.startedAt;
        if (hb.running && baseTime && hb.intervalMs) {
            const nextFire = new Date(baseTime).getTime() + hb.intervalMs;
            const remainMs = nextFire - Date.now();
            if (remainMs > 0) {
                const min = Math.floor(remainMs / 60000);
                const sec = Math.floor((remainMs % 60000) / 1000);
                countdownHtml = `<span style="color:var(--accent-primary);font-size:18px;font-weight:600;" id="sys-hb-countdown">${min}m ${sec}s</span>`;
            } else {
                countdownHtml = '<span style="color:#f59e0b;font-size:14px;">Firing now…</span>';
            }
        }

        const statusColor = hb.running ? '#22c55e' : '#ef4444';
        const statusLabel = hb.running ? 'Running' : 'Stopped';
        const intervalMin = hb.intervalMs ? (hb.intervalMs / 60000).toFixed(0) : '—';
        const lastFire = hb.lastFireTime ? new Date(hb.lastFireTime).toLocaleTimeString() : 'Never';

        const statusBadge = (status) => {
            const colors = { queued: '#60a5fa', in_progress: '#f59e0b', completed: '#22c55e', failed: '#ef4444' };
            return `<span style="font-size:9px;padding:1px 6px;border-radius:3px;background:${colors[status] || '#666'};color:#000;font-weight:500;">${status}</span>`;
        };

        const taskRow = (t) => `
            <div class="sys-modal__card" style="margin-bottom:6px;">
                <div class="sys-modal__card-header">
                    <span class="sys-modal__card-name">${escapeHtml(t.title)}</span>
                    ${statusBadge(t.status)}
                </div>
                <div class="sys-modal__card-desc">${escapeHtml(t.description || '—')}</div>
                <div style="font-size:9px;color:var(--text-muted);margin-top:4px;">
                    Priority: ${t.priority ?? '—'} · Agent: ${t.assignedAgent || 'auto'}
                    ${t.completedAt ? ` · Completed: ${new Date(t.completedAt).toLocaleString()}` : ''}
                </div>
                ${t.result ? `<div style="font-size:10px;color:var(--text-secondary);margin-top:4px;padding:6px;background:rgba(0,0,0,0.2);border-radius:4px;max-height:80px;overflow-y:auto;">${escapeHtml(t.result.slice(0, 300))}</div>` : ''}
            </div>
        `;

        this.contentEl.innerHTML = `
            <div class="sys-modal__section-header">
                <h3>💓 Heartbeat</h3>
                <span class="sys-modal__count" style="background:${statusColor}20;color:${statusColor};">${statusLabel}</span>
            </div>

            <!-- Status card -->
            <div class="sys-modal__card" style="margin-bottom:12px;">
                <div style="display:flex;align-items:center;justify-content:space-between;">
                    <div>
                        <div style="font-size:10px;color:var(--text-muted);text-transform:uppercase;letter-spacing:0.04em;">Next Fire In</div>
                        <div style="margin-top:4px;">${countdownHtml}</div>
                    </div>
                    <div style="text-align:right;font-size:10px;color:var(--text-secondary);line-height:1.8;">
                        <div>🔥 Fires: <strong>${hb.fireCount ?? 0}</strong></div>
                        <div>✅ Tasks executed: <strong>${hb.tasksExecuted ?? 0}</strong></div>
                        <div>⏱ Interval: <strong>${intervalMin}m</strong></div>
                        <div>🕐 Last fire: <strong>${lastFire}</strong></div>
                    </div>
                </div>
            </div>

            <!-- Currently executing -->
            ${executingTask ? `
                <div class="mem-subsection-title" style="margin-bottom:6px;">⚡ Currently Executing</div>
                ${taskRow(executingTask)}
            ` : '<div style="color:var(--text-muted);font-size:10px;margin-bottom:12px;">No task currently executing.</div>'}

            <!-- Queued tasks -->
            <div class="mem-subsection-title" style="margin-bottom:6px;">📋 Queued Tasks (${queuedTasks.length})</div>
            ${queuedTasks.length === 0
                ? '<div style="color:var(--text-muted);font-size:10px;margin-bottom:12px;">No tasks in queue.</div>'
                : queuedTasks.map(taskRow).join('')}

            <!-- Completed tasks -->
            ${completedTasks.length > 0 ? `
                <div class="mem-subsection-title" style="margin-top:12px;margin-bottom:6px;">✅ Completed (${completedTasks.length})</div>
                ${completedTasks.slice(0, 5).map(taskRow).join('')}
            ` : ''}

            <!-- Failed tasks -->
            ${failedTasks.length > 0 ? `
                <div class="mem-subsection-title" style="margin-top:12px;margin-bottom:6px;">❌ Failed (${failedTasks.length})</div>
                ${failedTasks.slice(0, 5).map(taskRow).join('')}
            ` : ''}
        `;

        // Live countdown timer
        if (hb.running && baseTime && hb.intervalMs) {
            const nextFire = new Date(baseTime).getTime() + hb.intervalMs;
            this._heartbeatTimer = setInterval(() => {
                const el = document.getElementById('sys-hb-countdown');
                if (!el) { clearInterval(this._heartbeatTimer); return; }
                const remainMs = nextFire - Date.now();
                if (remainMs <= 0) {
                    el.textContent = 'Firing now…';
                    el.style.color = '#f59e0b';
                    clearInterval(this._heartbeatTimer);
                    return;
                }
                const min = Math.floor(remainMs / 60000);
                const sec = Math.floor((remainMs % 60000) / 1000);
                el.textContent = `${min}m ${sec}s`;
            }, 1000);
        }
    }

    async _renderSkills() {
        const agents = ['conversation', 'ideation', 'planning', 'execution', 'reviewer'];

        // Fetch all registered + loaded per agent in parallel
        const [regRes, ...loadedResults] = await Promise.all([
            fetch(`${API_BASE}/api/skills/registry`).then(r => r.json()),
            ...agents.map(a => fetch(`${API_BASE}/api/skills/loaded/${a}`).then(r => r.json()).catch(() => ({ skills: [] })))
        ]);

        const allSkills = regRes.skills || [];

        // Build map of loaded skill IDs → which agents use them
        const activeMap = new Map(); // skillId → { skill, agents: [] }
        agents.forEach((agent, i) => {
            const loaded = loadedResults[i]?.skills || [];
            loaded.forEach(s => {
                if (!activeMap.has(s.id)) {
                    activeMap.set(s.id, { skill: s, agents: [agent] });
                } else {
                    activeMap.get(s.id).agents.push(agent);
                }
            });
        });

        const activeSkills = [...activeMap.values()];
        const availableSkills = allSkills.filter(s => !activeMap.has(s.id));

        const skillCard = (s, agentList) => `
            <div class="sys-modal__card">
                <div class="sys-modal__card-header">
                    <span class="sys-modal__card-name">${escapeHtml(s.name || s.id)}</span>
                    <span class="sys-modal__card-badge">${escapeHtml(s.category || 'builtin')}</span>
                </div>
                ${s.description ? `<div class="sys-modal__card-desc">${escapeHtml(s.description)}</div>` : ''}
                ${agentList ? `<div style="margin-top:4px;display:flex;gap:4px;flex-wrap:wrap;">${agentList.map(a =>
            `<span style="font-size:8px;padding:1px 5px;border-radius:3px;background:rgba(34,197,94,0.15);color:#22c55e;">${a}</span>`
        ).join('')}</div>` : ''}
            </div>
        `;

        this.contentEl.innerHTML = `
            <div class="sys-modal__section-header">
                <h3>📦 Active Skills</h3>
                <span class="sys-modal__count">${activeSkills.length} loaded</span>
            </div>
            <div class="sys-modal__list">
                ${activeSkills.length === 0 ? '<div class="sys-modal__empty">No active skills.</div>' :
                activeSkills.map(({ skill, agents: ag }) => skillCard(skill, ag)).join('')}
            </div>
            ${availableSkills.length > 0 ? `
                <button id="sys-toggle-avail-skills" style="margin-top:12px;background:none;border:1px solid rgba(255,255,255,0.1);color:var(--text-secondary);font-size:10px;padding:4px 10px;border-radius:4px;cursor:pointer;">
                    Show available skills (${availableSkills.length})
                </button>
                <div id="sys-avail-skills" style="display:none;margin-top:8px;">
                    <div class="sys-modal__section-header" style="margin-top:8px;">
                        <h3 style="font-size:12px;opacity:0.7;">📦 Available (Not Loaded)</h3>
                        <span class="sys-modal__count">${availableSkills.length}</span>
                    </div>
                    <div class="sys-modal__list">
                        ${availableSkills.map(s => skillCard(s, null)).join('')}
                    </div>
                </div>
            ` : ''}
        `;

        document.getElementById('sys-toggle-avail-skills')?.addEventListener('click', (e) => {
            const container = document.getElementById('sys-avail-skills');
            if (!container) return;
            const visible = container.style.display !== 'none';
            container.style.display = visible ? 'none' : 'block';
            e.target.textContent = visible
                ? `Show available skills (${availableSkills.length})`
                : `Hide available skills`;
        });
    }

    async _renderTasks() {
        // Load tasks, skills, and MCP tools from APIs
        let tasks = [];
        let skills = [];
        let mcpTools = [];
        try {
            const res = await fetch(`${API_BASE}/api/tasks/registry`);
            if (res.ok) { const d = await res.json(); tasks = d.tasks || []; }
        } catch { }
        try {
            const res = await fetch(`${API_BASE}/api/skills/registry`);
            if (res.ok) { const d = await res.json(); skills = d.skills || []; }
        } catch { }
        try {
            const res = await fetch(`${API_BASE}/api/mcp/registry`);
            if (res.ok) {
                const d = await res.json();
                const servers = d.servers || [];
                servers.forEach(s => {
                    (s.tools || []).forEach(t => {
                        mcpTools.push({ id: t.name, name: t.name, server: s.name, description: t.description || '' });
                    });
                });
            }
        } catch { }

        // Load workflows from localStorage
        let workflows = [];
        try {
            const stored = localStorage.getItem('baseclaw_workflows');
            workflows = stored ? JSON.parse(stored) : [];
        } catch { }

        // Update system-float count
        const tasksStatusEl = document.getElementById('sys-tasks-status');
        if (tasksStatusEl) tasksStatusEl.textContent = `${tasks.length} trained`;

        const builtinTasks = tasks.filter(t => t.isBuiltIn);
        const customTasks = tasks.filter(t => !t.isBuiltIn);

        const taskCardHtml = (task) => {
            const chips = [
                ...(task.estimatedDuration ? [`<span class="task-card__chip task-card__chip--duration">⏱ ${escapeHtml(task.estimatedDuration)}</span>`] : []),
                ...task.agentTypes.map(a => `<span class="task-card__chip task-card__chip--agent">${escapeHtml(a)}</span>`),
                ...task.requiredSkills.map(s => `<span class="task-card__chip task-card__chip--skill">📦 ${escapeHtml(s)}</span>`),
                ...task.requiredTools.map(t => `<span class="task-card__chip task-card__chip--tool">🔧 ${escapeHtml(t)}</span>`),
            ].join('');

            return `
                <div class="task-card ${task.isBuiltIn ? '' : 'task-card--custom'}" data-task-id="${task.id}">
                    <div class="task-card__top">
                        <span class="task-card__name">${escapeHtml(task.name)}</span>
                        <span class="task-card__badge task-card__badge--${task.category || 'general'}">${escapeHtml(task.category || 'general')}</span>
                    </div>
                    <div class="task-card__desc">${escapeHtml(task.description)}</div>
                    <div class="task-card__meta">${chips}</div>
                    <div class="task-card__actions">
                        <button class="task-card__action-btn" data-task-edit="${task.id}">${task.isBuiltIn ? '✏️ Edit Copy' : '✏️ Edit'}</button>
                        ${!task.isBuiltIn ? `<button class="task-card__action-btn task-card__action-btn--delete" data-task-delete="${task.id}">🗑 Delete</button>` : ''}
                    </div>
                </div>`;
        };

        const workflowHtml = workflows.map(wf => {
            const steps = wf.taskIds.map((taskId, i) => {
                const task = tasks.find(t => t.id === taskId);
                const name = task ? task.name : taskId;
                return `
                    <div class="workflow-step">
                        <span class="workflow-step__number">${i + 1}.</span>
                        <span class="workflow-step__name">${escapeHtml(name)}</span>
                        <div class="workflow-step__move">
                            <button class="workflow-step__move-btn" data-wf-move="${wf.id}" data-task-id="${taskId}" data-dir="-1">↑</button>
                            <button class="workflow-step__move-btn" data-wf-move="${wf.id}" data-task-id="${taskId}" data-dir="1">↓</button>
                        </div>
                        <span class="workflow-step__remove" data-wf-remove-task="${wf.id}" data-task-id="${taskId}">✕</span>
                    </div>`;
            }).join('');
            return `
                <div class="workflow-card" data-wf-id="${wf.id}">
                    <div class="workflow-card__header">
                        <input class="workflow-card__name-input" value="${escapeHtml(wf.name)}" data-wf-rename="${wf.id}">
                        <div class="workflow-card__actions">
                            <button class="workflow-card__btn workflow-card__btn--delete" data-wf-delete="${wf.id}">🗑</button>
                        </div>
                    </div>
                    <div class="workflow-card__steps">${steps}</div>
                    <button class="workflow-card__add-step" data-wf-add-task="${wf.id}">+ Add Task</button>
                </div>`;
        }).join('');

        // Build datalists for skills and tools autocomplete
        const skillOptions = skills.map(s => `<option value="${s.id}">${s.name || s.id}</option>`).join('');
        const toolOptions = mcpTools.map(t => `<option value="${t.id}">${t.name}${t.server ? ` (${t.server})` : ''}</option>`).join('');

        this.contentEl.innerHTML = `
            <div class="task-config" style="padding:16px;">
                <div class="task-library">
                    <div class="task-library__header">
                        <h3 class="task-library__title">Task Library</h3>
                        <button class="task-library__add-btn" id="sys-btn-add-task">+ New Task</button>
                    </div>

                    <!-- New Task Form (hidden by default) -->
                    <div class="task-form" id="sys-task-form" style="display:none;">
                        <div class="task-form__field">
                            <label>Name</label>
                            <input type="text" id="sys-task-form-name" placeholder="e.g. Analyze User Feedback">
                        </div>
                        <div class="task-form__field">
                            <label>Description</label>
                            <textarea id="sys-task-form-desc" placeholder="What does this task accomplish?" rows="2"></textarea>
                        </div>
                        <div class="task-form__row">
                            <div class="task-form__field task-form__field--half">
                                <label>Category</label>
                                <select id="sys-task-form-category">
                                    <option value="analysis">Analysis</option>
                                    <option value="development">Development</option>
                                    <option value="creative">Creative</option>
                                    <option value="review">Review</option>
                                    <option value="operations">Operations</option>
                                    <option value="integration">Integration</option>
                                    <option value="custom">Custom</option>
                                </select>
                            </div>
                            <div class="task-form__field task-form__field--half">
                                <label>Est. Duration</label>
                                <input type="text" id="sys-task-form-duration" placeholder="e.g. 15m">
                            </div>
                        </div>
                        <div class="task-form__field">
                            <label>Agent Types</label>
                            <div class="task-form__checkboxes" id="sys-task-form-agents">
                                <label class="task-form__checkbox"><input type="checkbox" value="ideation"> Ideation</label>
                                <label class="task-form__checkbox"><input type="checkbox" value="planning"> Planning</label>
                                <label class="task-form__checkbox"><input type="checkbox" value="execution" checked> Execution</label>
                                <label class="task-form__checkbox"><input type="checkbox" value="reviewer"> Reviewer</label>
                            </div>
                        </div>
                        <div class="task-form__field">
                            <label>Required Skills</label>
                            <div class="chip-input" id="sys-task-form-skills">
                                <div class="chip-input__chips" id="sys-task-skills-chips"></div>
                                <select class="chip-input__select" id="sys-task-skills-input">
                                    <option value="">Select a skill…</option>
                                    ${skills.map(s => `<option value="${s.id}">${s.name || s.id}</option>`).join('')}
                                </select>
                            </div>
                        </div>
                        <div class="task-form__field">
                            <label>Required Tools <span class="task-form__hint">(from MCP servers)</span></label>
                            <div class="chip-input" id="sys-task-form-tools">
                                <div class="chip-input__chips" id="sys-task-tools-chips"></div>
                                <select class="chip-input__select" id="sys-task-tools-input">
                                    <option value="">Select a tool…</option>
                                    ${mcpTools.map(t => `<option value="${t.id}">${t.name}${t.server ? ` (${t.server})` : ''}</option>`).join('')}
                                    ${mcpTools.length === 0 ? '<option value="" disabled>No MCP tools available</option>' : ''}
                                </select>
                            </div>
                        </div>
                        <div class="task-form__actions">
                            <button class="task-form__btn task-form__btn--save" id="sys-btn-save-task">Save Task</button>
                            <button class="task-form__btn task-form__btn--cancel" id="sys-btn-cancel-task">Cancel</button>
                        </div>
                    </div>

                    ${customTasks.length > 0 ? `
                    <div class="sys-modal__section-header" style="margin-top:8px;">
                        <h3 style="font-size:12px;">Custom Tasks</h3>
                        <span class="sys-modal__count">${customTasks.length}</span>
                    </div>` : ''}
                    <div class="task-library__list">
                        ${customTasks.map(taskCardHtml).join('')}
                    </div>

                    <div class="sys-modal__section-header" style="margin-top:12px;">
                        <h3 style="font-size:12px;">Built-in Tasks</h3>
                        <span class="sys-modal__count">${builtinTasks.length}</span>
                    </div>
                    <div class="task-library__list">
                        ${builtinTasks.map(taskCardHtml).join('')}
                    </div>
                </div>

                <div class="workflow-section">
                    <div class="workflow-section__header">
                        <h3 class="workflow-section__title">Workflows</h3>
                        <button class="workflow-section__add-btn" id="sys-btn-add-workflow">+ New Workflow</button>
                    </div>
                    <div class="workflow-list" id="sys-workflow-list">
                        ${workflows.length === 0 ? '<div class="workflow-list__empty">No workflows yet. Create one to organize tasks.</div>' : workflowHtml}
                    </div>
                </div>
            </div>
        `;

        // === Bind all event handlers ===
        this._taskFormState = { editingId: null, skillChips: [], toolChips: [], tasks, skills, workflows };

        // Show form
        document.getElementById('sys-btn-add-task')?.addEventListener('click', () => {
            this._taskFormState.editingId = null;
            this._taskFormState.skillChips = [];
            this._taskFormState.toolChips = [];
            document.getElementById('sys-task-form-name').value = '';
            document.getElementById('sys-task-form-desc').value = '';
            document.getElementById('sys-task-form-category').value = 'custom';
            document.getElementById('sys-task-form-duration').value = '';
            document.querySelectorAll('#sys-task-form-agents input').forEach(cb => cb.checked = cb.value === 'execution');
            document.getElementById('sys-task-skills-chips').innerHTML = '';
            document.getElementById('sys-task-tools-chips').innerHTML = '';
            document.getElementById('sys-task-form').style.display = 'block';
        });

        // Cancel form
        document.getElementById('sys-btn-cancel-task')?.addEventListener('click', () => {
            document.getElementById('sys-task-form').style.display = 'none';
        });

        // Save task
        document.getElementById('sys-btn-save-task')?.addEventListener('click', async () => {
            const name = document.getElementById('sys-task-form-name').value.trim();
            const desc = document.getElementById('sys-task-form-desc').value.trim();
            if (!name || !desc) { alert('Name and description are required.'); return; }
            const category = document.getElementById('sys-task-form-category').value;
            const duration = document.getElementById('sys-task-form-duration').value.trim() || undefined;
            const agentTypes = [...document.querySelectorAll('#sys-task-form-agents input:checked')].map(cb => cb.value);
            const id = this._taskFormState.editingId || name.toLowerCase().replace(/\s+/g, '-').replace(/[^a-z0-9-]/g, '');
            try {
                const res = await fetch(`${API_BASE}/api/tasks/custom`, {
                    method: 'POST', headers: { 'Content-Type': 'application/json' },
                    body: JSON.stringify({ id, name, description: desc, agentTypes, requiredSkills: this._taskFormState.skillChips, requiredTools: this._taskFormState.toolChips, category, estimatedDuration: duration }),
                });
                if (res.ok) { await this._renderTasks(); } else { const e = await res.json(); alert(e.error); }
            } catch (err) { alert(err.message); }
        });

        // Skill select
        document.getElementById('sys-task-skills-input')?.addEventListener('change', (e) => {
            const val = e.target.value;
            if (val && !this._taskFormState.skillChips.includes(val)) {
                this._taskFormState.skillChips.push(val);
                this._refreshTaskChips();
                this._refreshSelectOptions();
            }
            e.target.value = '';
        });

        // Tool select
        document.getElementById('sys-task-tools-input')?.addEventListener('change', (e) => {
            const val = e.target.value;
            if (val && !this._taskFormState.toolChips.includes(val)) {
                this._taskFormState.toolChips.push(val);
                this._refreshTaskChips();
                this._refreshSelectOptions();
            }
            e.target.value = '';
        });

        // Edit/delete task buttons
        this.contentEl.querySelectorAll('[data-task-edit]').forEach(btn => {
            btn.addEventListener('click', () => {
                const task = tasks.find(t => t.id === btn.dataset.taskEdit);
                if (!task) return;
                // Built-in tasks: create a custom copy (clear editingId so save generates new ID)
                // Custom tasks: edit in-place (keep editingId)
                this._taskFormState.editingId = task.isBuiltIn ? null : task.id;
                this._taskFormState.skillChips = [...(task.requiredSkills || [])];
                this._taskFormState.toolChips = [...(task.requiredTools || [])];
                document.getElementById('sys-task-form-name').value = task.isBuiltIn ? `${task.name} (Custom)` : task.name;
                document.getElementById('sys-task-form-desc').value = task.description;
                document.getElementById('sys-task-form-category').value = task.category || 'custom';
                document.getElementById('sys-task-form-duration').value = task.estimatedDuration || '';
                document.querySelectorAll('#sys-task-form-agents input').forEach(cb => cb.checked = task.agentTypes?.includes(cb.value));
                this._refreshTaskChips();
                this._refreshSelectOptions();
                document.getElementById('sys-task-form').style.display = 'block';
                // Scroll form into view
                document.getElementById('sys-task-form').scrollIntoView({ behavior: 'smooth', block: 'start' });
            });
        });

        this.contentEl.querySelectorAll('[data-task-delete]').forEach(btn => {
            btn.addEventListener('click', async () => {
                if (!confirm(`Delete task "${btn.dataset.taskDelete}"?`)) return;
                try {
                    await fetch(`${API_BASE}/api/tasks/custom/${encodeURIComponent(btn.dataset.taskDelete)}`, { method: 'DELETE' });
                    await this._renderTasks();
                } catch (err) { alert(err.message); }
            });
        });

        // Add workflow
        document.getElementById('sys-btn-add-workflow')?.addEventListener('click', () => {
            this._taskFormState.workflows.push({ id: `wf-${Date.now()}`, name: 'New Workflow', taskIds: [] });
            localStorage.setItem('baseclaw_workflows', JSON.stringify(this._taskFormState.workflows));
            this._renderTasks();
        });

        // Workflow: rename
        this.contentEl.querySelectorAll('[data-wf-rename]').forEach(input => {
            input.addEventListener('change', () => {
                const wf = this._taskFormState.workflows.find(w => w.id === input.dataset.wfRename);
                if (wf) { wf.name = input.value; localStorage.setItem('baseclaw_workflows', JSON.stringify(this._taskFormState.workflows)); }
            });
        });

        // Workflow: delete
        this.contentEl.querySelectorAll('[data-wf-delete]').forEach(btn => {
            btn.addEventListener('click', () => {
                this._taskFormState.workflows = this._taskFormState.workflows.filter(w => w.id !== btn.dataset.wfDelete);
                localStorage.setItem('baseclaw_workflows', JSON.stringify(this._taskFormState.workflows));
                this._renderTasks();
            });
        });

        // Workflow: move task
        this.contentEl.querySelectorAll('[data-wf-move]').forEach(btn => {
            btn.addEventListener('click', () => {
                const wf = this._taskFormState.workflows.find(w => w.id === btn.dataset.wfMove);
                if (!wf) return;
                const idx = wf.taskIds.indexOf(btn.dataset.taskId);
                const newIdx = idx + parseInt(btn.dataset.dir);
                if (newIdx < 0 || newIdx >= wf.taskIds.length) return;
                [wf.taskIds[idx], wf.taskIds[newIdx]] = [wf.taskIds[newIdx], wf.taskIds[idx]];
                localStorage.setItem('baseclaw_workflows', JSON.stringify(this._taskFormState.workflows));
                this._renderTasks();
            });
        });

        // Workflow: remove task
        this.contentEl.querySelectorAll('[data-wf-remove-task]').forEach(el => {
            el.addEventListener('click', () => {
                const wf = this._taskFormState.workflows.find(w => w.id === el.dataset.wfRemoveTask);
                if (wf) {
                    wf.taskIds = wf.taskIds.filter(t => t !== el.dataset.taskId);
                    localStorage.setItem('baseclaw_workflows', JSON.stringify(this._taskFormState.workflows));
                    this._renderTasks();
                }
            });
        });

        // Workflow: add task picker
        this.contentEl.querySelectorAll('[data-wf-add-task]').forEach(btn => {
            btn.addEventListener('click', () => {
                const existing = btn.parentElement.querySelector('.workflow-task-picker');
                if (existing) { existing.remove(); return; }
                const wfId = btn.dataset.wfAddTask;
                const wf = this._taskFormState.workflows.find(w => w.id === wfId);
                const available = tasks.filter(t => !wf?.taskIds.includes(t.id));
                const picker = document.createElement('div');
                picker.className = 'workflow-task-picker';
                picker.innerHTML = `
                    <input class="workflow-task-picker__input" placeholder="Search tasks…" autofocus>
                    <div class="workflow-task-picker__list">
                        ${available.map(t => `<div class="workflow-task-picker__option" data-pick-task="${t.id}">${escapeHtml(t.name)}</div>`).join('')}
                    </div>`;
                btn.parentElement.appendChild(picker);
                const input = picker.querySelector('.workflow-task-picker__input');
                input.focus();
                input.addEventListener('input', () => {
                    const q = input.value.toLowerCase();
                    picker.querySelectorAll('.workflow-task-picker__option').forEach(opt => {
                        opt.style.display = opt.textContent.toLowerCase().includes(q) ? '' : 'none';
                    });
                });
                picker.querySelector('.workflow-task-picker__list').addEventListener('click', (e) => {
                    const opt = e.target.closest('[data-pick-task]');
                    if (opt && wf) {
                        wf.taskIds.push(opt.dataset.pickTask);
                        localStorage.setItem('baseclaw_workflows', JSON.stringify(this._taskFormState.workflows));
                        this._renderTasks();
                    }
                });
                setTimeout(() => {
                    const closePicker = (e) => { if (!picker.contains(e.target)) { picker.remove(); document.removeEventListener('click', closePicker); } };
                    document.addEventListener('click', closePicker);
                }, 100);
            });
        });
    }

    _refreshTaskChips() {
        const skillEl = document.getElementById('sys-task-skills-chips');
        const toolEl = document.getElementById('sys-task-tools-chips');
        if (skillEl) {
            skillEl.innerHTML = this._taskFormState.skillChips.map(s =>
                `<span class="chip-input__chip chip-input__chip--skill">${escapeHtml(s)}<span class="chip-input__chip-remove" data-remove-skill="${s}">✕</span></span>`
            ).join('');
            skillEl.querySelectorAll('[data-remove-skill]').forEach(el => {
                el.addEventListener('click', () => {
                    this._taskFormState.skillChips = this._taskFormState.skillChips.filter(v => v !== el.dataset.removeSkill);
                    this._refreshTaskChips();
                    this._refreshSelectOptions();
                });
            });
        }
        if (toolEl) {
            toolEl.innerHTML = this._taskFormState.toolChips.map(t =>
                `<span class="chip-input__chip chip-input__chip--tool">${escapeHtml(t)}<span class="chip-input__chip-remove" data-remove-tool="${t}">✕</span></span>`
            ).join('');
            toolEl.querySelectorAll('[data-remove-tool]').forEach(el => {
                el.addEventListener('click', () => {
                    this._taskFormState.toolChips = this._taskFormState.toolChips.filter(v => v !== el.dataset.removeTool);
                    this._refreshTaskChips();
                    this._refreshSelectOptions();
                });
            });
        }
    }

    _refreshSelectOptions() {
        // Hide already-selected skills from the dropdown
        const skillSelect = document.getElementById('sys-task-skills-input');
        if (skillSelect) {
            [...skillSelect.options].forEach(opt => {
                if (opt.value) {
                    opt.disabled = this._taskFormState.skillChips.includes(opt.value);
                    opt.style.display = opt.disabled ? 'none' : '';
                }
            });
        }
        // Hide already-selected tools from the dropdown
        const toolSelect = document.getElementById('sys-task-tools-input');
        if (toolSelect) {
            [...toolSelect.options].forEach(opt => {
                if (opt.value) {
                    opt.disabled = this._taskFormState.toolChips.includes(opt.value);
                    opt.style.display = opt.disabled ? 'none' : '';
                }
            });
        }
    }

    async _renderMCPs() {
        const res = await fetch(`${API_BASE}/api/mcp/registry`);
        const data = await res.json();
        const servers = data.servers || [];

        let html = `
            <div class="sys-modal__section-header">
                <h3>🔌 MCP Servers</h3>
                <span class="sys-modal__count">${servers.length} servers</span>
            </div>
            <div class="sys-modal__list">
        `;

        for (const srv of servers) {
            let toolsHtml = '';
            try {
                const tRes = await fetch(`${API_BASE}/api/mcp/tools/${srv.id}`);
                const tData = await tRes.json();
                const tools = tData.tools || [];
                toolsHtml = tools.map(t => `
                    <div style="font-size:10px;padding:3px 0;color:var(--text-secondary);">
                        <code style="color:var(--accent-primary);">${escapeHtml(t.name)}</code>
                        ${t.description ? ` — ${escapeHtml(t.description.slice(0, 80))}` : ''}
                    </div>
                `).join('');
            } catch { /* ignore */ }

            html += `
                <div class="sys-modal__card">
                    <div class="sys-modal__card-header">
                        <span class="sys-modal__card-name">${escapeHtml(srv.name || srv.id)}</span>
                        <span class="sys-modal__card-badge">${srv.transport || 'stdio'}</span>
                    </div>
                    ${toolsHtml ? `<div style="margin-top:6px;border-top:1px solid rgba(255,255,255,0.06);padding-top:6px;">${toolsHtml}</div>` : ''}
                </div>
            `;
        }

        html += '</div>';
        this.contentEl.innerHTML = html;
    }

    async _renderUserPreferences() {
        const res = await fetch(`${API_BASE}/api/user-preferences`);
        const data = await res.json();
        const facts = data.facts || [];

        this.contentEl.innerHTML = `
            <div class="sys-modal__section-header">
                <h3>👤 User Preferences</h3>
                <span class="sys-modal__count">${facts.length} facts</span>
            </div>
            <div class="sys-modal__description">
                Important user preferences and personal facts, automatically extracted from conversations. Stored in <code>data/user-preferences.md</code>.
            </div>
            ${facts.length === 0
                ? '<div class="sys-modal__empty">No preferences stored yet. Chat with the agent and share personal information — it will be remembered here.</div>'
                : `<div style="display:flex;flex-direction:column;gap:8px;">
                    ${facts.map((f, i) => `
                        <div class="sys-modal__card" style="padding:10px 14px;">
                            <span style="color:var(--text-secondary);font-size:11px;margin-right:6px;">${i + 1}.</span>
                            ${escapeHtml(f)}
                        </div>
                    `).join('')}
                </div>`
            }
            <div style="margin-top:12px;display:flex;gap:8px;">
                <button class="mem-reset-btn" id="sys-clear-prefs">🗑 Clear Preferences</button>
            </div>
        `;

        document.getElementById('sys-clear-prefs')?.addEventListener('click', async () => {
            if (!confirm('Clear all user preferences?')) return;
            await fetch(`${API_BASE}/api/user-preferences`, { method: 'DELETE' });
            this._renderUserPreferences();
        });
    }

    async _renderRAGFiles() {
        const res = await fetch(`${API_BASE}/api/rag/files`);
        const data = await res.json();
        const files = data.files || [];

        this.contentEl.innerHTML = `
            <div class="sys-modal__section-header">
                <h3>📄 RAG Files</h3>
                <span class="sys-modal__count">${files.length} files</span>
            </div>
            ${files.length === 0
                ? '<div class="sys-modal__empty">No files uploaded. Use the 📎 button to upload documents.</div>'
                : `<div class="sys-modal__table-wrap">
                    <table class="sys-modal__table">
                        <thead>
                            <tr>
                                <th>Filename</th>
                                <th>Type</th>
                                <th>Size</th>
                                <th>Chunks</th>
                                <th>Date</th>
                                <th></th>
                            </tr>
                        </thead>
                        <tbody>
                            ${files.map(f => `
                                <tr>
                                    <td title="${escapeHtml(f.filename)}">${escapeHtml(f.filename)}</td>
                                    <td><span class="sys-modal__card-badge">${escapeHtml(f.fileType || '—')}</span></td>
                                    <td>${this._formatBytes(f.sizeBytes)}</td>
                                    <td>${f.chunkCount}</td>
                                    <td>${new Date(f.createdAt).toLocaleDateString()}</td>
                                    <td style="display:flex;gap:4px;">
                                        <a href="${API_BASE}/api/rag/files/${encodeURIComponent(f.filename)}/download" download
                                           style="font-size:12px;text-decoration:none;padding:2px 6px;border-radius:3px;background:rgba(99,102,241,0.15);color:var(--accent-primary);cursor:pointer;"
                                           title="Download">⬇</a>
                                        <button class="mem-reset-btn sys-rag-delete" data-rag-filename="${escapeHtml(f.filename)}">🗑</button>
                                    </td>
                                </tr>
                            `).join('')}
                        </tbody>
                    </table>
                </div>`
            }
            <div style="margin-top:12px;display:flex;gap:8px;">
                <button class="mem-reset-btn" id="sys-clear-rag">🗑 Clear All RAG</button>
            </div>
        `;
        this._attachRAGHandlers();
    }

    async _renderEpisodic() {
        let count = '—';
        let recentEpisodes = [];
        try {
            const res = await fetch(`${API_BASE}/api/node/conversation/memory/episodic`);
            const data = await res.json();
            count = data.total ?? data.episodes?.length ?? '—';
            recentEpisodes = data.episodes || [];
        } catch { /* ignore */ }

        const episodeCard = (ep) => {
            const taskPreview = (ep.taskDescription || '').slice(0, 120);
            const outcomePreview = (ep.outcome || '').slice(0, 150);
            const fullOutcome = (ep.outcome || '').length > 150 ? ep.outcome : null;
            const dur = ep.durationMs ? `${(ep.durationMs / 1000).toFixed(1)}s` : '—';
            const date = ep.createdAt ? new Date(ep.createdAt).toLocaleString() : '—';
            const agentColor = { conversation: '#60a5fa', ideation: '#a78bfa', planning: '#34d399', execution: '#f59e0b', reviewer: '#f472b6' };
            return `
                <div class="sys-modal__card" style="margin-bottom:6px;">
                    <div style="display:flex;align-items:center;justify-content:space-between;margin-bottom:4px;">
                        <span style="font-size:8px;padding:1px 5px;border-radius:3px;background:${agentColor[ep.agentType] || '#666'}22;color:${agentColor[ep.agentType] || '#999'};">${ep.agentType}</span>
                        <span style="font-size:8px;color:var(--text-muted);">${dur} · ${date}</span>
                    </div>
                    <div style="font-size:10px;color:var(--text-primary);font-weight:500;margin-bottom:3px;">${escapeHtml(taskPreview)}${taskPreview.length < (ep.taskDescription || '').length ? '…' : ''}</div>
                    <div class="sys-ep-preview" style="font-size:10px;color:var(--text-secondary);line-height:1.4;">${escapeHtml(outcomePreview)}${fullOutcome ? '…' : ''}</div>
                    ${fullOutcome ? `
                        <button class="sys-ep-expand" style="margin-top:3px;background:none;border:none;color:var(--accent-primary);font-size:9px;cursor:pointer;padding:0;">▸ Show full outcome</button>
                        <div class="sys-ep-full" style="display:none;margin-top:4px;font-size:10px;color:var(--text-secondary);line-height:1.4;white-space:pre-wrap;word-break:break-word;max-height:200px;overflow-y:auto;padding:6px;background:rgba(0,0,0,0.15);border-radius:4px;">${escapeHtml(fullOutcome)}</div>
                    ` : ''}
                </div>
            `;
        };

        this.contentEl.innerHTML = `
            <div class="sys-modal__section-header">
                <h3>📖 Episodic Memory</h3>
                <span class="sys-modal__count">${count} episodes</span>
            </div>
            <div style="font-size:10px;color:var(--text-muted);margin-bottom:12px;">
                Search conversation episodes by task description or outcome.
            </div>

            <!-- Search bar -->
            <div style="display:flex;gap:6px;align-items:center;margin-bottom:12px;">
                <input type="text" id="sys-ep-query" placeholder="Search episodes…"
                    style="flex:1;padding:6px 10px;font-size:11px;background:rgba(255,255,255,0.05);border:1px solid rgba(255,255,255,0.1);border-radius:6px;color:var(--text-primary);outline:none;">
                <button id="sys-ep-search-btn" style="padding:5px 12px;font-size:10px;background:var(--accent-primary,#6366f1);color:#fff;border:none;border-radius:4px;cursor:pointer;white-space:nowrap;">
                    🔍 Search
                </button>
            </div>

            <!-- Results area -->
            <div id="sys-ep-results">
                ${recentEpisodes.length > 0
                ? `<div style="font-size:9px;color:var(--text-muted);margin-bottom:6px;">Recent episodes</div>${recentEpisodes.slice(0, 10).map(episodeCard).join('')}`
                : '<div style="color:var(--text-muted);font-size:10px;text-align:center;padding:20px 0;">No episodes yet.</div>'}
            </div>

            <div style="margin-top:16px;padding-top:12px;border-top:1px solid rgba(255,255,255,0.06);">
                <button class="mem-reset-btn" id="sys-clear-episodic">🗑 Clear All Episodes</button>
            </div>
        `;

        // Expand handlers for initial episodes
        this._attachEpisodeExpanders();

        // Search handler
        const searchBtn = document.getElementById('sys-ep-search-btn');
        const queryInput = document.getElementById('sys-ep-query');
        const resultsEl = document.getElementById('sys-ep-results');

        const doSearch = async () => {
            const q = queryInput.value.trim();
            if (!q) return;
            searchBtn.disabled = true;
            searchBtn.textContent = '⏳';
            resultsEl.innerHTML = '<div style="color:var(--text-muted);font-size:10px;text-align:center;padding:20px 0;">Searching…</div>';

            try {
                // Search across all agents
                const agents = ['conversation', 'ideation', 'planning', 'execution', 'reviewer'];
                const responses = await Promise.all(
                    agents.map(a => fetch(`${API_BASE}/api/node/${a}/memory/episodic/search?q=${encodeURIComponent(q)}`).then(r => r.json()).catch(() => ({ episodes: [] })))
                );

                // Merge and deduplicate by ID, sort by date
                const seen = new Set();
                const allEps = [];
                responses.forEach(r => {
                    (r.episodes || []).forEach(ep => {
                        if (!seen.has(ep.id)) { seen.add(ep.id); allEps.push(ep); }
                    });
                });
                allEps.sort((a, b) => new Date(b.createdAt) - new Date(a.createdAt));

                if (allEps.length === 0) {
                    resultsEl.innerHTML = '<div style="color:var(--text-muted);font-size:10px;text-align:center;padding:20px 0;">No episodes found.</div>';
                } else {
                    resultsEl.innerHTML = `
                        <div style="font-size:9px;color:var(--text-muted);margin-bottom:6px;">${allEps.length} episodes matching "${escapeHtml(q)}"</div>
                        ${allEps.map(episodeCard).join('')}
                    `;
                    this._attachEpisodeExpanders();
                }
            } catch (err) {
                resultsEl.innerHTML = `<div style="color:#ef4444;font-size:10px;padding:12px 0;">Error: ${err.message}</div>`;
            } finally {
                searchBtn.disabled = false;
                searchBtn.textContent = '🔍 Search';
            }
        };

        searchBtn?.addEventListener('click', doSearch);
        queryInput?.addEventListener('keydown', (e) => { if (e.key === 'Enter') doSearch(); });

        document.getElementById('sys-clear-episodic')?.addEventListener('click', () => this._resetNamespace('episodic'));
    }

    _attachEpisodeExpanders() {
        this.contentEl.querySelectorAll('.sys-ep-expand').forEach(btn => {
            btn.addEventListener('click', () => {
                const fullEl = btn.nextElementSibling;
                const previewEl = btn.previousElementSibling;
                const visible = fullEl.style.display !== 'none';
                fullEl.style.display = visible ? 'none' : 'block';
                previewEl.style.display = visible ? 'block' : 'none';
                btn.textContent = visible ? '▸ Show full outcome' : '▾ Hide full outcome';
            });
        });
    }

    async _renderKnowledge() {
        let queryCount = '—';
        try {
            const res = await fetch(`${API_BASE}/api/node/conversation/memory/semantic`);
            const data = await res.json();
            queryCount = data.totalQueries ?? '—';
        } catch { /* ignore */ }

        this.contentEl.innerHTML = `
            <div class="sys-modal__section-header">
                <h3>🧠 Knowledge Memory</h3>
                <span class="sys-modal__count">${queryCount} recent queries</span>
            </div>
            <div style="font-size:10px;color:var(--text-muted);margin-bottom:12px;">
                Search Pinecone memories by meaning. Results are ranked by semantic similarity.
            </div>

            <!-- Search bar -->
            <div style="display:flex;gap:6px;align-items:center;margin-bottom:12px;">
                <input type="text" id="sys-km-query" placeholder="Search memories…"
                    style="flex:1;padding:6px 10px;font-size:11px;background:rgba(255,255,255,0.05);border:1px solid rgba(255,255,255,0.1);border-radius:6px;color:var(--text-primary);outline:none;">
                <select id="sys-km-ns" style="padding:5px 8px;font-size:10px;background:rgba(255,255,255,0.05);border:1px solid rgba(255,255,255,0.1);border-radius:4px;color:var(--text-primary);">
                    <option value="knowledge">Knowledge</option>
                    <option value="rag">RAG</option>
                </select>
                <input type="number" id="sys-km-topk" value="10" min="1" max="50"
                    style="width:44px;padding:5px;font-size:10px;background:rgba(255,255,255,0.05);border:1px solid rgba(255,255,255,0.1);border-radius:4px;color:var(--text-primary);text-align:center;"
                    title="Top K results">
                <button id="sys-km-search-btn" style="padding:5px 12px;font-size:10px;background:var(--accent-primary,#6366f1);color:#fff;border:none;border-radius:4px;cursor:pointer;white-space:nowrap;">
                    🔍 Search
                </button>
            </div>

            <!-- Results area -->
            <div id="sys-km-results" style="min-height:60px;">
                <div style="color:var(--text-muted);font-size:10px;text-align:center;padding:20px 0;">
                    Type a query and hit Search to browse memories.
                </div>
            </div>

            <div style="margin-top:16px;padding-top:12px;border-top:1px solid rgba(255,255,255,0.06);">
                <button class="mem-reset-btn" id="sys-clear-knowledge">🗑 Clear All Knowledge</button>
            </div>
        `;

        // Search handler
        const searchBtn = document.getElementById('sys-km-search-btn');
        const queryInput = document.getElementById('sys-km-query');
        const resultsEl = document.getElementById('sys-km-results');

        const doSearch = async () => {
            const q = queryInput.value.trim();
            if (!q) return;
            const ns = document.getElementById('sys-km-ns').value;
            const topK = parseInt(document.getElementById('sys-km-topk').value || '10');
            searchBtn.disabled = true;
            searchBtn.textContent = '⏳';
            resultsEl.innerHTML = '<div style="color:var(--text-muted);font-size:10px;text-align:center;padding:20px 0;">Searching…</div>';

            try {
                const res = await fetch(`${API_BASE}/api/node/conversation/memory/semantic/query`, {
                    method: 'POST',
                    headers: { 'Content-Type': 'application/json' },
                    body: JSON.stringify({ query: q, namespace: ns, topK }),
                });
                const data = await res.json();
                const results = data.results || [];

                if (results.length === 0) {
                    resultsEl.innerHTML = '<div style="color:var(--text-muted);font-size:10px;text-align:center;padding:20px 0;">No results found.</div>';
                } else {
                    resultsEl.innerHTML = `
                        <div style="font-size:9px;color:var(--text-muted);margin-bottom:8px;">${results.length} results from <strong>${ns}</strong></div>
                        ${results.map((r, i) => {
                        const score = (r.score * 100).toFixed(1);
                        const content = r.content || r.pageContent || r.metadata?.text || '';
                        const source = r.metadata?.source_file || r.metadata?.source || '';
                        const preview = content.slice(0, 200);
                        const full = content.length > 200 ? content : null;
                        return `
                                <div class="sys-modal__card" style="margin-bottom:6px;">
                                    <div style="display:flex;align-items:center;justify-content:space-between;margin-bottom:4px;">
                                        <span style="font-size:10px;font-weight:500;color:var(--text-primary);">#${i + 1}</span>
                                        <div style="display:flex;align-items:center;gap:6px;">
                                            ${source ? `<span style="font-size:8px;padding:1px 5px;border-radius:3px;background:rgba(99,102,241,0.15);color:var(--accent-primary);">${escapeHtml(source)}</span>` : ''}
                                            <span style="font-size:9px;color:${parseFloat(score) > 80 ? '#22c55e' : parseFloat(score) > 50 ? '#f59e0b' : '#ef4444'};">${score}%</span>
                                        </div>
                                    </div>
                                    <div style="width:100%;height:3px;background:rgba(255,255,255,0.06);border-radius:2px;margin-bottom:6px;">
                                        <div style="height:100%;width:${score}%;background:${parseFloat(score) > 80 ? '#22c55e' : parseFloat(score) > 50 ? '#f59e0b' : '#ef4444'};border-radius:2px;"></div>
                                    </div>
                                    <div class="sys-km-preview" style="font-size:10px;color:var(--text-secondary);line-height:1.5;white-space:pre-wrap;word-break:break-word;">${escapeHtml(preview)}${full ? '…' : ''}</div>
                                    ${full ? `
                                        <button class="sys-km-expand" style="margin-top:4px;background:none;border:none;color:var(--accent-primary);font-size:9px;cursor:pointer;padding:0;">▸ Show full</button>
                                        <div class="sys-km-full" style="display:none;margin-top:4px;font-size:10px;color:var(--text-secondary);line-height:1.5;white-space:pre-wrap;word-break:break-word;max-height:300px;overflow-y:auto;padding:6px;background:rgba(0,0,0,0.15);border-radius:4px;">${escapeHtml(full)}</div>
                                    ` : ''}
                                </div>
                            `;
                    }).join('')}
                    `;

                    // Expand/collapse handlers
                    resultsEl.querySelectorAll('.sys-km-expand').forEach(btn => {
                        btn.addEventListener('click', () => {
                            const fullEl = btn.nextElementSibling;
                            const previewEl = btn.previousElementSibling;
                            const visible = fullEl.style.display !== 'none';
                            fullEl.style.display = visible ? 'none' : 'block';
                            previewEl.style.display = visible ? 'block' : 'none';
                            btn.textContent = visible ? '▸ Show full' : '▾ Hide full';
                        });
                    });
                }
            } catch (err) {
                resultsEl.innerHTML = `<div style="color:#ef4444;font-size:10px;padding:12px 0;">Error: ${err.message}</div>`;
            } finally {
                searchBtn.disabled = false;
                searchBtn.textContent = '🔍 Search';
            }
        };

        searchBtn?.addEventListener('click', doSearch);
        queryInput?.addEventListener('keydown', (e) => { if (e.key === 'Enter') doSearch(); });

        document.getElementById('sys-clear-knowledge')?.addEventListener('click', () => this._resetNamespace('knowledge'));
    }

    _attachRAGHandlers() {
        // Per-file delete
        this.contentEl.querySelectorAll('.sys-rag-delete').forEach(btn => {
            btn.addEventListener('click', async (e) => {
                e.stopPropagation();
                const filename = btn.dataset.ragFilename;
                if (!confirm(`Delete "${filename}" from RAG? This cannot be undone.`)) return;
                btn.disabled = true;
                btn.textContent = '⏳';
                try {
                    const res = await fetch(`${API_BASE}/api/rag/files/${encodeURIComponent(filename)}`, { method: 'DELETE' });
                    const data = await res.json();
                    if (data.success) {
                        await this._renderRAGFiles(); // refresh
                    } else {
                        btn.textContent = '❌';
                    }
                } catch {
                    btn.textContent = '❌';
                }
            });
        });

        // Clear all RAG
        document.getElementById('sys-clear-rag')?.addEventListener('click', () => this._resetNamespace('rag'));
    }

    async _resetNamespace(ns) {
        const labels = { rag: 'RAG documents', knowledge: 'Knowledge memories', episodic: 'Episodic episodes' };
        if (!confirm(`Are you sure you want to delete all ${labels[ns] || ns}? This cannot be undone.`)) return;
        try {
            const res = await fetch(`${API_BASE}/api/memory/reset/${ns}`, { method: 'DELETE' });
            const data = await res.json();
            if (data.success) {
                // Refresh the current section
                await this._renderContent();
            }
        } catch (err) {
            console.error(`Failed to reset ${ns}:`, err);
        }
    }

    _formatBytes(bytes) {
        if (!bytes || bytes === 0) return '0 B';
        const k = 1024;
        const sizes = ['B', 'KB', 'MB', 'GB'];
        const i = Math.floor(Math.log(bytes) / Math.log(k));
        return parseFloat((bytes / Math.pow(k, i)).toFixed(1)) + ' ' + sizes[i];
    }
}

// ══════════════════════════════════════════════════════════════
// Task Configuration Manager
// ══════════════════════════════════════════════════════════════

class TaskConfigManager {
    constructor() {
        this.listEl = document.getElementById('task-library-list');
        this.formEl = document.getElementById('task-form');
        this.workflowListEl = document.getElementById('workflow-list');
        this.tasks = [];
        this.skills = [];
        this.workflows = this._loadWorkflows();
        this._editingTaskId = null;
        this._skillChips = [];
        this._toolChips = [];
        this._loaded = false;

        this._bindEvents();
    }

    _bindEvents() {
        // Add task button
        document.getElementById('btn-add-task')?.addEventListener('click', () => this._showForm());

        // Cancel form
        document.getElementById('btn-cancel-task')?.addEventListener('click', () => this._hideForm());

        // Save task
        document.getElementById('btn-save-task')?.addEventListener('click', () => this._saveTask());

        // Skill chip input
        const skillInput = document.getElementById('task-skills-input');
        skillInput?.addEventListener('keydown', (e) => {
            if (e.key === 'Enter' && skillInput.value.trim()) {
                e.preventDefault();
                this._addChip('skill', skillInput.value.trim());
                skillInput.value = '';
            }
        });

        // Tool chip input
        const toolInput = document.getElementById('task-tools-input');
        toolInput?.addEventListener('keydown', (e) => {
            if (e.key === 'Enter' && toolInput.value.trim()) {
                e.preventDefault();
                this._addChip('tool', toolInput.value.trim());
                toolInput.value = '';
            }
        });

        // Add workflow button
        document.getElementById('btn-add-workflow')?.addEventListener('click', () => this._addWorkflow());
    }

    async loadTasks() {
        if (this._loaded) return;

        try {
            // Fetch tasks from API
            const res = await fetch(`${API_BASE}/api/tasks/registry`);
            if (res.ok) {
                const data = await res.json();
                this.tasks = data.tasks || [];
            }
        } catch (err) {
            console.warn('[TaskConfig] Failed to fetch tasks:', err);
            this.tasks = [];
        }

        try {
            // Fetch skills for autocomplete
            const res = await fetch(`${API_BASE}/api/skills/registry`);
            if (res.ok) {
                const data = await res.json();
                this.skills = data.skills || [];
                this._populateSkillsDatalist();
            }
        } catch { /* skills autocomplete not critical */ }

        this._loaded = true;
        this._renderTaskList();
        this._renderWorkflows();
    }

    _populateSkillsDatalist() {
        const datalist = document.getElementById('skills-datalist');
        if (!datalist) return;
        datalist.innerHTML = this.skills.map(s =>
            `<option value="${s.id}">${s.name}</option>`
        ).join('');
    }

    // ── Task List Rendering ────────────────────────────────────

    _renderTaskList() {
        if (!this.listEl) return;
        if (this.tasks.length === 0) {
            this.listEl.innerHTML = '<div class="task-library__loading">No tasks registered yet.</div>';
            return;
        }

        this.listEl.innerHTML = this.tasks.map(task => `
            <div class="task-card ${task.isBuiltIn ? '' : 'task-card--custom'}" data-task-id="${task.id}">
                <div class="task-card__top">
                    <span class="task-card__name">${this._esc(task.name)}</span>
                    <span class="task-card__badge task-card__badge--${task.category || 'general'}">${this._esc(task.category || 'general')}</span>
                </div>
                <div class="task-card__desc">${this._esc(task.description)}</div>
                <div class="task-card__meta">
                    ${task.estimatedDuration ? `<span class="task-card__chip task-card__chip--duration">⏱ ${this._esc(task.estimatedDuration)}</span>` : ''}
                    ${task.agentTypes.map(a => `<span class="task-card__chip task-card__chip--agent">${this._esc(a)}</span>`).join('')}
                    ${task.requiredSkills.map(s => `<span class="task-card__chip task-card__chip--skill">📦 ${this._esc(s)}</span>`).join('')}
                    ${task.requiredTools.map(t => `<span class="task-card__chip task-card__chip--tool">🔧 ${this._esc(t)}</span>`).join('')}
                </div>
                ${!task.isBuiltIn ? `
                <div class="task-card__actions">
                    <button class="task-card__action-btn" onclick="window.__taskConfigManager._editTask('${task.id}')">✏️ Edit</button>
                    <button class="task-card__action-btn task-card__action-btn--delete" onclick="window.__taskConfigManager._deleteTask('${task.id}')">🗑 Delete</button>
                </div>` : ''}
            </div>
        `).join('');
    }

    // ── Task Form ──────────────────────────────────────────────

    _showForm(task = null) {
        this._editingTaskId = task?.id || null;
        this._skillChips = task?.requiredSkills ? [...task.requiredSkills] : [];
        this._toolChips = task?.requiredTools ? [...task.requiredTools] : [];

        document.getElementById('task-form-name').value = task?.name || '';
        document.getElementById('task-form-desc').value = task?.description || '';
        document.getElementById('task-form-category').value = task?.category || 'custom';
        document.getElementById('task-form-duration').value = task?.estimatedDuration || '';

        // Agent type checkboxes
        const checkboxes = document.querySelectorAll('#task-form-agents input[type="checkbox"]');
        checkboxes.forEach(cb => {
            cb.checked = task?.agentTypes ? task.agentTypes.includes(cb.value) : cb.value === 'execution';
        });

        this._renderChips();
        this.formEl.style.display = 'block';
    }

    _hideForm() {
        this.formEl.style.display = 'none';
        this._editingTaskId = null;
        this._skillChips = [];
        this._toolChips = [];
    }

    _addChip(type, value) {
        if (type === 'skill' && !this._skillChips.includes(value)) {
            this._skillChips.push(value);
        } else if (type === 'tool' && !this._toolChips.includes(value)) {
            this._toolChips.push(value);
        }
        this._renderChips();
    }

    _removeChip(type, value) {
        if (type === 'skill') {
            this._skillChips = this._skillChips.filter(v => v !== value);
        } else {
            this._toolChips = this._toolChips.filter(v => v !== value);
        }
        this._renderChips();
    }

    _renderChips() {
        const skillChipsEl = document.getElementById('task-skills-chips');
        const toolChipsEl = document.getElementById('task-tools-chips');

        if (skillChipsEl) {
            skillChipsEl.innerHTML = this._skillChips.map(s =>
                `<span class="chip-input__chip chip-input__chip--skill">${this._esc(s)}<span class="chip-input__chip-remove" onclick="window.__taskConfigManager._removeChip('skill','${s}')">✕</span></span>`
            ).join('');
        }

        if (toolChipsEl) {
            toolChipsEl.innerHTML = this._toolChips.map(t =>
                `<span class="chip-input__chip chip-input__chip--tool">${this._esc(t)}<span class="chip-input__chip-remove" onclick="window.__taskConfigManager._removeChip('tool','${t}')">✕</span></span>`
            ).join('');
        }
    }

    async _saveTask() {
        const name = document.getElementById('task-form-name').value.trim();
        const description = document.getElementById('task-form-desc').value.trim();
        const category = document.getElementById('task-form-category').value;
        const estimatedDuration = document.getElementById('task-form-duration').value.trim() || undefined;

        if (!name || !description) {
            alert('Name and description are required.');
            return;
        }

        const agentTypes = [];
        document.querySelectorAll('#task-form-agents input[type="checkbox"]:checked').forEach(cb => {
            agentTypes.push(cb.value);
        });

        const id = this._editingTaskId || name.toLowerCase().replace(/\s+/g, '-').replace(/[^a-z0-9-]/g, '');

        try {
            const res = await fetch(`${API_BASE}/api/tasks/custom`, {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({
                    id,
                    name,
                    description,
                    agentTypes,
                    requiredSkills: this._skillChips,
                    requiredTools: this._toolChips,
                    category,
                    estimatedDuration,
                }),
            });

            if (res.ok) {
                this._hideForm();
                this._loaded = false;
                await this.loadTasks();
            } else {
                const err = await res.json();
                alert(`Failed to save task: ${err.error}`);
            }
        } catch (err) {
            alert(`Network error: ${err.message}`);
        }
    }

    async _deleteTask(taskId) {
        if (!confirm(`Delete task "${taskId}"?`)) return;

        try {
            const res = await fetch(`${API_BASE}/api/tasks/custom/${encodeURIComponent(taskId)}`, {
                method: 'DELETE',
            });

            if (res.ok) {
                // Also remove from workflows
                this.workflows.forEach(wf => {
                    wf.taskIds = wf.taskIds.filter(t => t !== taskId);
                });
                this._saveWorkflows();
                this._loaded = false;
                await this.loadTasks();
                this._renderWorkflows();
            }
        } catch (err) {
            alert(`Failed to delete: ${err.message}`);
        }
    }

    _editTask(taskId) {
        const task = this.tasks.find(t => t.id === taskId);
        if (task) this._showForm(task);
    }

    // ── Workflow Management ────────────────────────────────────

    _loadWorkflows() {
        try {
            const stored = localStorage.getItem('baseclaw_workflows');
            return stored ? JSON.parse(stored) : [];
        } catch { return []; }
    }

    _saveWorkflows() {
        localStorage.setItem('baseclaw_workflows', JSON.stringify(this.workflows));
    }

    _addWorkflow() {
        const wf = {
            id: `wf-${Date.now()}`,
            name: 'New Workflow',
            taskIds: [],
        };
        this.workflows.push(wf);
        this._saveWorkflows();
        this._renderWorkflows();
    }

    _deleteWorkflow(wfId) {
        this.workflows = this.workflows.filter(wf => wf.id !== wfId);
        this._saveWorkflows();
        this._renderWorkflows();
    }

    _renameWorkflow(wfId, newName) {
        const wf = this.workflows.find(w => w.id === wfId);
        if (wf) {
            wf.name = newName;
            this._saveWorkflows();
        }
    }

    _addTaskToWorkflow(wfId, taskId) {
        const wf = this.workflows.find(w => w.id === wfId);
        if (wf && !wf.taskIds.includes(taskId)) {
            wf.taskIds.push(taskId);
            this._saveWorkflows();
            this._renderWorkflows();
        }
    }

    _removeTaskFromWorkflow(wfId, taskId) {
        const wf = this.workflows.find(w => w.id === wfId);
        if (wf) {
            wf.taskIds = wf.taskIds.filter(t => t !== taskId);
            this._saveWorkflows();
            this._renderWorkflows();
        }
    }

    _moveTaskInWorkflow(wfId, taskId, direction) {
        const wf = this.workflows.find(w => w.id === wfId);
        if (!wf) return;
        const idx = wf.taskIds.indexOf(taskId);
        if (idx < 0) return;
        const newIdx = idx + direction;
        if (newIdx < 0 || newIdx >= wf.taskIds.length) return;
        // Swap
        [wf.taskIds[idx], wf.taskIds[newIdx]] = [wf.taskIds[newIdx], wf.taskIds[idx]];
        this._saveWorkflows();
        this._renderWorkflows();
    }

    _renderWorkflows() {
        if (!this.workflowListEl) return;
        if (this.workflows.length === 0) {
            this.workflowListEl.innerHTML = '<div class="workflow-list__empty">No workflows yet. Create one to organize tasks.</div>';
            return;
        }

        this.workflowListEl.innerHTML = this.workflows.map(wf => {
            const steps = wf.taskIds.map((taskId, i) => {
                const task = this.tasks.find(t => t.id === taskId);
                const name = task ? task.name : taskId;
                return `
                    <div class="workflow-step">
                        <span class="workflow-step__number">${i + 1}.</span>
                        <span class="workflow-step__name">${this._esc(name)}</span>
                        <div class="workflow-step__move">
                            <button class="workflow-step__move-btn" onclick="window.__taskConfigManager._moveTaskInWorkflow('${wf.id}','${taskId}',-1)">↑</button>
                            <button class="workflow-step__move-btn" onclick="window.__taskConfigManager._moveTaskInWorkflow('${wf.id}','${taskId}',1)">↓</button>
                        </div>
                        <span class="workflow-step__remove" onclick="window.__taskConfigManager._removeTaskFromWorkflow('${wf.id}','${taskId}')">✕</span>
                    </div>`;
            }).join('');

            return `
                <div class="workflow-card" data-wf-id="${wf.id}">
                    <div class="workflow-card__header">
                        <input class="workflow-card__name-input" value="${this._esc(wf.name)}" onchange="window.__taskConfigManager._renameWorkflow('${wf.id}', this.value)">
                        <div class="workflow-card__actions">
                            <button class="workflow-card__btn workflow-card__btn--delete" onclick="window.__taskConfigManager._deleteWorkflow('${wf.id}')">🗑</button>
                        </div>
                    </div>
                    <div class="workflow-card__steps">${steps}</div>
                    <button class="workflow-card__add-step" onclick="window.__taskConfigManager._showTaskPicker('${wf.id}', this)">+ Add Task</button>
                </div>`;
        }).join('');
    }

    _showTaskPicker(wfId, btnEl) {
        // Remove existing picker
        const existing = btnEl.parentElement.querySelector('.workflow-task-picker');
        if (existing) { existing.remove(); return; }

        const picker = document.createElement('div');
        picker.className = 'workflow-task-picker';

        const availableTasks = this.tasks.filter(t => {
            const wf = this.workflows.find(w => w.id === wfId);
            return wf && !wf.taskIds.includes(t.id);
        });

        picker.innerHTML = `
            <input class="workflow-task-picker__input" placeholder="Search tasks…" autofocus>
            <div class="workflow-task-picker__list">
                ${availableTasks.map(t => `
                    <div class="workflow-task-picker__option" data-task-id="${t.id}">${this._esc(t.name)}</div>
                `).join('')}
            </div>`;

        btnEl.parentElement.appendChild(picker);

        const input = picker.querySelector('.workflow-task-picker__input');
        const list = picker.querySelector('.workflow-task-picker__list');

        input.focus();

        // Filter on type
        input.addEventListener('input', () => {
            const q = input.value.toLowerCase();
            list.querySelectorAll('.workflow-task-picker__option').forEach(opt => {
                opt.style.display = opt.textContent.toLowerCase().includes(q) ? '' : 'none';
            });
        });

        // Select task
        list.addEventListener('click', (e) => {
            const opt = e.target.closest('.workflow-task-picker__option');
            if (opt) {
                this._addTaskToWorkflow(wfId, opt.dataset.taskId);
                picker.remove();
            }
        });

        // Close on outside click (delayed)
        setTimeout(() => {
            const close = (e) => {
                if (!picker.contains(e.target)) { picker.remove(); document.removeEventListener('click', close); }
            };
            document.addEventListener('click', close);
        }, 100);
    }

    _esc(str) {
        const div = document.createElement('div');
        div.textContent = str || '';
        return div.innerHTML;
    }
}
