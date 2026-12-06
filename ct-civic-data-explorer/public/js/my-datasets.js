import { api, loadSession } from './api.js';
import { h } from './dom.js';
import { boot, formatDate, privateBadge, renderHeader, showStatus } from './layout.js';

async function initializeMyDatasets() {
  const { user } = await loadSession();
  renderHeader(user);
  const datasets = await api('/datasets?scope=private');
  datasets.sort((a, b) => new Date(b.uploadedAt) - new Date(a.uploadedAt));
  const status = document.getElementById('page-status');
  const list = document.getElementById('private-datasets');
  list.replaceChildren(...datasets.map((dataset) => datasetEntry(dataset, list, status)));
  showStatus(status, datasets.length ? '' : 'Upload a CSV or Excel file to get started.');
}

function datasetEntry(dataset, list, status) {
  const detailsUrl = `/dataset?id=${dataset.id}`;
  const meta = [dataset.vintage, `version ${dataset.version}`, formatDate(dataset.uploadedAt)].join(' · ');
  const deleteButton = h('button', {
    type: 'button',
    class: 'link danger-link',
    'aria-label': `Delete ${dataset.displayName}`,
    onClick: async () => {
      const name = dataset.displayName;
      if (!confirm(`Permanently delete "${name}" (version ${dataset.version})?`)) return;

      deleteButton.disabled = true;
      showStatus(status, '');
      try {
        await api(`/datasets/${dataset.id}`, { method: 'DELETE' });
        entry.remove();
        showStatus(status, `Deleted "${name}".`, 'ok');
        (list.querySelector('button') ?? document.getElementById('upload-dataset')).focus();
      } catch (err) {
        showStatus(status, err.message, 'error');
      } finally {
        deleteButton.disabled = false;
      }
    },
  }, 'Delete');
  const entry = h('li', { class: 'saved-report' },
    h('div', { class: 'saved-report-body' },
      h('h2', { class: 'saved-report-title' }, h('a', { href: detailsUrl }, dataset.displayName)),
      h('p', { class: 'dash-card-meta' }, meta, ' ', privateBadge())),
    h('div', { class: 'saved-report-actions' },
      h('a', { class: 'button secondary', href: `/builder?dataset=${dataset.id}` }, 'Create report'),
      h('a', { href: `/chat?dataset=${dataset.id}` }, 'Ask AI'),
      deleteButton));
  return entry;
}

boot(initializeMyDatasets);
