// Settings → Email → Categories: your categories in your own words, the rules that sort mail into them (top to
// bottom, first match wins, one category per email unless a rule also shows it elsewhere), and the AI: suggesting
// categories and rules from your words, with questions about every overlap, applied only when you say so.
import { useState } from 'react';
import Categories from '../models/categories';
import { state, shownAddress, BusyButton, classNames, hasKind, icons } from '../models/core';
import { useDraft } from '../models/hooks';
import { heads } from '../controllers/data';
import { categorySetup, saveCategories, suggestCategories, answerQuestion, applyProposal, discardProposal } from '../controllers/categories';
import { Card } from './shared';

const newRule = (category) => ({ id: `rule-${Date.now().toString(36)}`, name: '', enabled: true, when: [{ field: 'from', op: 'is', value: '' }], category, alsoIn: [] });
const describe = (condition) => `${Categories.FIELDS[condition.field]} ${Categories.OPS[condition.op]} ${condition.field === 'label' ? Categories.LABELS[condition.value] || condition.value : condition.value}`;

export function MailCategories() {
  const saved = categorySetup();
  const [draft, setDraft, dirty] = useDraft(saved);
  const nameOf = (id) => draft.categories.find((category) => category.id === id)?.name || id;
  const changeCategory = (index, patch) => setDraft({ ...draft, categories: draft.categories.map((category, position) => (position === index ? { ...category, ...patch } : category)) });
  const removeCategory = (id) => setDraft({ ...draft, categories: draft.categories.filter((category) => category.id !== id), rules: draft.rules.filter((rule) => rule.category !== id) });
  const changeRule = (index, patch) => setDraft({ ...draft, rules: draft.rules.map((rule, position) => (position === index ? { ...rule, ...patch } : rule)) });
  const moveRule = (index, step) => { const rules = [...draft.rules]; [rules[index], rules[index + step]] = [rules[index + step], rules[index]]; setDraft({ ...draft, rules }); };
  return <Card badge={icons.list} badgeClassName="g" title="Categories" subtitle="Every email goes to one category: Focus, Main and Ad to start, or your own">
    <p className="hint">Rules run top to bottom and the first one that matches decides. Mail no rule matches goes where the AI's reading puts it (when that's on), else to the default category. An email shows in a second category only when its rule says <i>also show in</i>.</p>
    <p className="hint">A category marked <b>No AI</b> (Ad, to start) costs no tokens: mail your rules put there is never read by the AI on its own. Its rules need to be precise, since no AI looks at that mail; you can still click <i>Read with AI anyway</i> on one email.</p>

    <div className="sub">Your categories</div>
    {draft.categories.map((category, index) => <div key={category.id} className="cat-row">
      <input className="field" value={category.name} maxLength={40} onChange={(changeEvent) => changeCategory(index, { name: changeEvent.target.value })} aria-label="Category name" />
      <input className="field" value={category.description} maxLength={300} placeholder="In your words: what belongs here" onChange={(changeEvent) => changeCategory(index, { description: changeEvent.target.value })} aria-label="What belongs here" />
      <label className="check" title="Mail no rule matches goes here"><input type="radio" name="cat-default" checked={draft.defaultCategory === category.id} onChange={() => setDraft({ ...draft, defaultCategory: category.id })} />Default</label>
      <label className="check" title="Mail your rules put here is never read by the AI on its own: no tokens spent on it"><input type="checkbox" checked={!!category.noAi} onChange={(changeEvent) => changeCategory(index, { noAi: changeEvent.target.checked })} />No AI</label>
      <label className="check" title="Ads: kept out of All, Unread, Urgent and Muted. This mail shows only when you pick this category."><input type="checkbox" checked={!!category.ads} onChange={(changeEvent) => changeCategory(index, { ads: changeEvent.target.checked })} />Ads</label>
      <button className="btn tiny ghost" disabled={draft.categories.length <= 1} onClick={() => removeCategory(category.id)} title="Remove (its rules go too)">Remove</button>
    </div>)}
    <div className="row"><button className="btn tiny ghost" disabled={draft.categories.length >= Categories.MAX_CATEGORIES} onClick={() => setDraft({ ...draft, categories: [...draft.categories, { id: `c-${Date.now().toString(36)}`, name: 'New category', description: '' }] })}>Add category</button></div>

    <div className="sub">Rules</div>
    {draft.rules.map((rule, index) => <div key={rule.id} className={classNames('ctx-box', 'rule', !rule.enabled && 'off')}>
      <div className="row rule-head">
        <label className="check"><input type="checkbox" checked={rule.enabled} aria-label={`Use rule ${index + 1}`} title="On: this rule is used" onChange={(changeEvent) => changeRule(index, { enabled: changeEvent.target.checked })} />{index + 1}.</label>
        <input aria-label="Rule name" className="field" value={rule.name} placeholder="Name, e.g. Newsletters go to Ad" onChange={(changeEvent) => changeRule(index, { name: changeEvent.target.value })} />
        <button className="btn tiny ghost" disabled={!index} onClick={() => moveRule(index, -1)} title="Move earlier" aria-label={`Move rule ${index + 1} earlier`}>↑</button>
        <button className="btn tiny ghost" disabled={index === draft.rules.length - 1} onClick={() => moveRule(index, 1)} title="Move later" aria-label={`Move rule ${index + 1} later`}>↓</button>
        <button className="btn tiny ghost" onClick={() => setDraft({ ...draft, rules: draft.rules.filter((_rule, position) => position !== index) })}>Remove</button></div>
      <span className="rule-label">When all of these hold:</span>
      {rule.when.map((condition, conditionIndex) => <Condition key={conditionIndex} condition={condition}
        onChange={(patch) => changeRule(index, { when: rule.when.map((existing, position) => (position === conditionIndex ? { ...existing, ...patch } : existing)) })}
        onRemove={rule.when.length > 1 ? () => changeRule(index, { when: rule.when.filter((_condition, position) => position !== conditionIndex) }) : null} />)}
      <div className="row"><button className="btn tiny ghost" onClick={() => changeRule(index, { when: [...rule.when, { field: 'subject', op: 'contains', value: '' }] })}>And…</button></div>
      <div className="rule-line"><span className="rule-label">Put it in</span>
        <select aria-label="Category" className="field" value={rule.category} onChange={(changeEvent) => changeRule(index, { category: changeEvent.target.value, alsoIn: rule.alsoIn.filter((id) => id !== changeEvent.target.value) })}>
          {draft.categories.map((category) => <option key={category.id} value={category.id}>{category.name}</option>)}</select></div>
      {draft.categories.length > 1 && <div className="rule-line"><span className="rule-label">Also show in</span>
        {draft.categories.filter((category) => category.id !== rule.category).map((category) => <label key={category.id} className="check">
          <input type="checkbox" checked={rule.alsoIn.includes(category.id)} onChange={(changeEvent) => changeRule(index, { alsoIn: changeEvent.target.checked ? [...rule.alsoIn, category.id] : rule.alsoIn.filter((id) => id !== category.id) })} />{category.name}</label>)}
        {!rule.alsoIn.length && <span className="rule-note">(none: {nameOf(rule.category)} only)</span>}</div>}
    </div>)}
    <div className="row"><button className="btn tiny ghost" disabled={draft.rules.length >= Categories.MAX_RULES} onClick={() => setDraft({ ...draft, rules: [...draft.rules, newRule(draft.defaultCategory)] })}>Add rule</button></div>

    <label className="check"><input type="checkbox" checked={draft.useAi} onChange={(changeEvent) => setDraft({ ...draft, useAi: changeEvent.target.checked })} />When no rule matches, use the AI's reading of the email (it picks one of your categories; rules always come first)</label>

    <AiReading draft={draft} setDraft={setDraft} />

    <div className="row end">
      {dirty && <button className="btn ghost" onClick={() => setDraft(saved)}>Undo changes</button>}
      <button className="btn ghost" onClick={() => setDraft({ ...structuredClone(Categories.DEFAULTS), choices: saved.choices })}>Start from Focus, Main and Ad</button>
      <BusyButton className="btn primary" busy="Saving…" disabled={!dirty} onClick={async () => { const { setup } = await saveCategories(draft); setDraft(setup); }}>Save categories</BusyButton></div>

    <SuggestWithAi />
  </Card>;
}

// Which mail the AI reads and summarises on its own: your rules first, then No AI categories, then your default
function AiReading({ draft, setDraft }) {
  const rules = draft.aiRules || [];
  const change = (index, patch) => setDraft({ ...draft, aiRules: rules.map((rule, position) => (position === index ? { ...rule, ...patch } : rule)) });
  const move = (index, step) => { const next = [...rules]; [next[index], next[index + step]] = [next[index + step], next[index]]; setDraft({ ...draft, aiRules: next }); };
  const noAi = draft.categories.filter((category) => category.noAi).map((category) => category.name);
  return <>
    <div className="sub">What the AI reads and summarises</div>
    <p className="hint" style={{ marginTop: 0 }}>Every email the AI reads costs tokens. These rules run first, top to bottom; then mail in a No AI category ({noAi.length ? noAi.join(', ') : 'none yet'}) is left alone; then your choice below decides. You can always click <i>Analyse</i> on one email yourself.</p>
    {rules.map((rule, index) => <div key={rule.id} className={classNames('ctx-box', 'rule', !rule.enabled && 'off')}>
      <div className="row rule-head">
        <label className="check"><input type="checkbox" checked={rule.enabled} aria-label={`Use AI reading rule ${index + 1}`} title="On: this rule is used" onChange={(changeEvent) => change(index, { enabled: changeEvent.target.checked })} />{index + 1}.</label>
        <select className="field" value={rule.action} onChange={(changeEvent) => change(index, { action: changeEvent.target.value })} aria-label="What the AI does">
          <option value="read">Read and summarise</option><option value="skip">Don't read</option></select>
        <input aria-label="AI reading rule name" className="field" value={rule.name} placeholder="Name, e.g. Client mail" onChange={(changeEvent) => change(index, { name: changeEvent.target.value })} />
        <button className="btn tiny ghost" disabled={!index} onClick={() => move(index, -1)} title="Move earlier" aria-label={`Move AI reading rule ${index + 1} earlier`}>↑</button>
        <button className="btn tiny ghost" disabled={index === rules.length - 1} onClick={() => move(index, 1)} title="Move later" aria-label={`Move AI reading rule ${index + 1} later`}>↓</button>
        <button className="btn tiny ghost" onClick={() => setDraft({ ...draft, aiRules: rules.filter((_rule, position) => position !== index) })}>Remove</button></div>
      <span className="rule-label">When all of these hold:</span>
      {rule.when.map((condition, conditionIndex) => <Condition key={conditionIndex} condition={condition}
        onChange={(patch) => change(index, { when: rule.when.map((existing, position) => (position === conditionIndex ? { ...existing, ...patch } : existing)) })}
        onRemove={rule.when.length > 1 ? () => change(index, { when: rule.when.filter((_condition, position) => position !== conditionIndex) }) : null} />)}
      <div className="row"><button className="btn tiny ghost" onClick={() => change(index, { when: [...rule.when, { field: 'subject', op: 'contains', value: '' }] })}>And…</button></div>
    </div>)}
    <div className="row"><button className="btn tiny ghost" disabled={rules.length >= Categories.MAX_RULES} onClick={() => setDraft({ ...draft, aiRules: [...rules, { id: `ai-${Date.now().toString(36)}`, name: '', enabled: true, action: 'read', when: [{ field: 'domain', op: 'is', value: '' }] }] })}>Add AI reading rule</button></div>
    <div className="row"><span className="muted">Everything else</span>
      <label className="check"><input type="radio" name="ai-default" checked={draft.aiDefault !== 'skip'} onChange={() => setDraft({ ...draft, aiDefault: 'read' })} />Read and summarise</label>
      <label className="check"><input type="radio" name="ai-default" checked={draft.aiDefault === 'skip'} onChange={() => setDraft({ ...draft, aiDefault: 'skip' })} />Don't read (only what my rules ask for)</label></div>
  </>;
}

// a condition about tasks only once tasks are connected; about accounts only with more than one
const fieldAvailable = (field) => (field === 'linked' ? hasKind('tasks') : field === 'account' ? (state.config.accounts || []).length > 1 : true);

function Condition({ condition, onChange, onRemove }) {
  const valueField = {
    label: <select aria-label="Value" className="field" value={condition.value} onChange={(changeEvent) => onChange({ value: changeEvent.target.value })}><option value="">Choose…</option>{Object.entries(Categories.LABELS).map(([label, name]) => <option key={label} value={label}>{name}</option>)}</select>,
    urgency: <select aria-label="Value" className="field" value={condition.value} onChange={(changeEvent) => onChange({ value: changeEvent.target.value })}><option value="">Choose…</option>{Categories.URGENCY.map((level) => <option key={level} value={level}>{level}</option>)}</select>,
    linked: <select aria-label="Value" className="field" value={condition.value} onChange={(changeEvent) => onChange({ value: changeEvent.target.value })}><option value="yes">yes</option><option value="no">no</option></select>,
    account: <select aria-label="Value" className="field" value={condition.value} onChange={(changeEvent) => onChange({ value: changeEvent.target.value })}><option value="">Choose…</option>{state.config.accounts.map((account) => <option key={account.id} value={account.id.toLowerCase()}>{shownAddress(account.email)}</option>)}</select>,
  }[condition.field] || <input aria-label="Value" className="field" value={condition.value} placeholder={condition.field === 'domain' ? 'example.com' : condition.field === 'from' ? 'name@example.com' : 'words'} onChange={(changeEvent) => onChange({ value: changeEvent.target.value })} />;
  const choosable = (field) => ['label', 'urgency', 'linked', 'account'].includes(field);
  return <div className="row cond">
    <select aria-label="Field" className="field" value={condition.field} onChange={(changeEvent) => onChange({ field: changeEvent.target.value, value: changeEvent.target.value === 'linked' ? 'yes' : '', op: choosable(changeEvent.target.value) ? 'is' : condition.op })}>
      {Object.entries(Categories.FIELDS).filter(([field]) => fieldAvailable(field) || field === condition.field).map(([field, name]) => <option key={field} value={field}>{name}</option>)}</select>
    <select aria-label="Condition" className="field" value={condition.op} onChange={(changeEvent) => onChange({ op: changeEvent.target.value })}>
      {Object.entries(Categories.OPS).filter(([op]) => !choosable(condition.field) || op !== 'contains').map(([op, name]) => <option key={op} value={op}>{name}</option>)}</select>
    {valueField}
    {onRemove && <button className="btn tiny ghost" onClick={onRemove} title="Remove this condition" aria-label="Remove this condition">×</button>}
  </div>;
}

// The AI proposes from your words and a sample of your mail (sender, subject, preview: never the body); every overlap
// it sees comes back as a question, starting on "only in one". Nothing changes until you apply.
function SuggestWithAi() {
  const [words, setWords] = useState('');
  const proposal = state.categoryProposal;
  const nameIn = (id) => proposal?.categories.find((category) => category.id === id)?.name || id;
  if (!state.config.ai.connected) return <p className="muted small">Connect an AI assistant (Settings → AI assistants) to have it suggest categories and rules from your own words.</p>;
  return <>
    <div className="sub">Suggest with AI</div>
    <p className="hint" style={{ marginTop: 0 }}>Say how you want your mail sorted, in your own words. The AI looks at the sender, subject and preview of your recent mail (not the bodies), proposes categories and rules, and asks you wherever mail could fit two categories. You review it before anything changes.</p>
    <textarea aria-label="How you want your mail sorted" className="field" rows={3} value={words} placeholder={'e.g. "Mail from people I work with goes to Focus, newsletters to Reading, receipts to Receipts"'} onChange={(changeEvent) => setWords(changeEvent.target.value)} />
    <div className="row end"><BusyButton className="btn primary" busy="Asking the AI…" onClick={() => suggestCategories(words, heads(state.emails))}>Suggest categories and rules</BusyButton></div>
    {proposal && <div className="ctx-box proposal">
      <b>The AI's proposal</b> <span className="muted small">by {proposal.by}{proposal.model !== 'default' ? ` (${proposal.model})` : ''}: nothing is applied yet</span>
      <ul className="steps">{proposal.categories.map((category) => <li key={category.id}><b>{category.name}</b>{proposal.defaultCategory === category.id ? ' (default)' : ''}{category.noAi ? ' (no AI: costs no tokens)' : ''}: {category.description}</li>)}</ul>
      <span className="muted small">Rules, first match wins:</span>
      <ol className="steps">{proposal.rules.map((rule) => <li key={rule.name}><b>{rule.name}</b>: {rule.when.map(describe).join(' and ')} → {nameIn(rule.category)}</li>)}</ol>
      {proposal.questions.length ? <>
        <b>The AI asks you</b><p className="muted small" style={{ marginTop: 0 }}>Each email goes to one category. Choose where mail that could fit two should show.</p>
        {proposal.questions.map((question) => <div key={question.id} className="question">
          <p>{question.question}</p>{question.why && <p className="muted small">{question.why}</p>}
          <label className="check"><input type="radio" name={question.id} checked={proposal.answers[question.id] === 'only'} onChange={() => answerQuestion(question.id, 'only')} />Only in {nameIn(question.category)}</label>
          <label className="check"><input type="radio" name={question.id} checked={proposal.answers[question.id] === 'both'} onChange={() => answerQuestion(question.id, 'both')} />In both {nameIn(question.category)} and {nameIn(question.also)}</label>
        </div>)}</> : <p className="muted small">The AI saw no mail that could fit two categories, so every email will be in exactly one.</p>}
      {proposal.notes && <p className="muted small">{proposal.notes}</p>}
      <div className="row end"><button className="btn ghost" onClick={discardProposal}>Discard</button>
        <BusyButton className="btn primary" busy="Applying…" onClick={applyProposal}>Use these categories and rules</BusyButton></div>
      <p className="muted small">Using them replaces your categories and rules (your choices on single emails stay, where their category still exists).</p>
    </div>}
  </>;
}
