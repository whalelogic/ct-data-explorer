/**
 * Report building and the saved report library (SRS US005–US008).
 *
 * buildReport() turns a validated selection into render-ready report data. That one
 * object is returned as JSON for the live preview and handed to the PDF renderer,
 * so both always show the same figures.
 */
import { randomUUID } from 'node:crypto';
import { withTransaction } from '../db/pool.js';
import { resolveReportStyle } from '../shared/report-style.js';
import { HttpError } from '../lib/http-error.js';
import { formatValue } from '../shared/format.js';
import * as reports from '../repositories/reports.js';
import * as datasets from '../repositories/datasets.js';
import * as indicators from '../repositories/indicators.js';
import * as observations from '../repositories/observations.js';
import * as towns from '../repositories/towns.js';
import { computeValue } from './compute.js';
import { parseMarkup } from './markup.js';
import { presentDataset, presentIndicator, presentPlace } from './presenters.js';
import { comparisonIndicatorKey, selectionSchema } from './selection.js';
import { buildRecordReport } from './record-reports.js';
import { approvedDefinitions, datasetIndicators, requireApprovedSelection } from './field-curation.js';
import { applyFieldPresentation, appendFieldNotes } from './presentation.js';
import { buildChartBlocks } from './report-charts.js';
import {
  buildCustomFields, computeSummaries, customIndicatorKeys, isSummaryIndicator, withoutCustomIndicators, withoutSummaryIndicators,
} from './custom-indicators.js';
import { createSlug } from './slugs.js';
import { PLACE_GROUPS, benchmarkWording, describePlaces, reportGeography } from './row-labels.js';
import { requireAccessibleDataset } from './datasets.service.js';
import { compareDatasets } from './dataset-comparison.js';
import { trackReportUsage } from './dataset-usage.js';

const TIME_ZONE = 'America/New_York';

/**
 * @param {import('zod').infer<typeof selectionSchema>} selection already validated
 * @param {{ now?: Date, user?: object }} [options]
 */
export async function buildReport(fullSelection, { now = new Date(), user } = {}) {
  if (fullSelection.comparison) return buildComparisonReport(fullSelection, user, now);
  const dataset = await requireActiveDataset(fullSelection.dataset, user);
  const includeUploadDetails = Boolean(user);
  if (dataset.data_format === 'records') {
    return buildRecordReport(fullSelection, dataset, now, { includeUploadDetails });
  }
  if (fullSelection.compareBy && !reportGeography(fullSelection.compareBy)) {
    throw new HttpError(400, 'This dataset offers comparison by Connecticut geography. Choose an available geography.');
  }
  // Summary fields provide one value for the whole report.
  const selection = withoutSummaryIndicators(fullSelection);
  const places = await resolveObservationPlaces(selection, dataset);
  const { selectedIndicators, approvedIndicators } = await resolveIndicators(selection, dataset);
  const placeIds = places.map((place) => place.id);
  const valuesByPlace = await observations.valuesByTown(dataset.id, placeIds);
  const rows = buildIndicatorRows(selectedIndicators, places, valuesByPlace);

  const placeSummaries = places.map(presentPlace);
  const comparedPlaces = places.filter((place) => place.geo_type !== 'state');
  const rowNoun = placeNoun(comparedPlaces);
  const benchmark = await loadPlaceBenchmark(fullSelection, dataset, comparedPlaces, valuesByPlace);
  const summaries = computeSummaries(
    fullSelection,
    applyFieldPresentation(approvedIndicators, { fields: dataset.presentation?.fields }),
    comparedPlaces,
    {
      readValue: (place, field) => computeValue(field, valuesByPlace.get(place.id)),
      nameOf: (place) => place.name,
      rowNoun,
    },
    benchmark,
  );
  const generatedOn = now.toLocaleDateString('en-CA', { timeZone: TIME_ZONE }); // YYYY-MM-DD
  const datasetSummary = presentDataset(dataset, { includeUploadDetails });
  const blocks = [];
  for (const layoutBlock of selection.layout) {
    // A report of summaries only has no per-row fields to chart or tabulate.
    if (rows.length > 0 || layoutBlock.type === 'text') {
      blocks.push(...buildBlocks(layoutBlock, rows, placeSummaries));
    }
  }

  appendFieldNotes(blocks, rows);

  return {
    style: resolveReportStyle(dataset.presentation?.style, selection.styleOverrides),
    rowNoun: rowNoun[0].toUpperCase() + rowNoun.slice(1),
    title: selection.title || describePlaces(placeSummaries, selection.allRows),
    subtitle: selection.subtitle || `${dataset.presentation?.displayName || dataset.name}, ${dataset.vintage}`,
    showTitle: selection.showTitle,
    dataset: datasetSummary,
    places: placeSummaries,
    indicators: rows,
    summaries,
    blocks,
    generatedOn,
    sourceLine:
      `Source: ${dataset.source}. Dataset: ${dataset.name}, ${dataset.vintage} (version ${dataset.version}). ` +
      `Generated ${generatedOn} with CT Civic Data Explorer.`,
  };
}

async function buildComparisonReport(selection, user, now) {
  const { dataset, datasets, places, indicators, rowNoun, comparison } = await compareDatasets(selection, user);
  const rowBased = ['label', 'fields'].includes(comparison.groupBy);
  const siteLabels = datasets.map((item) => `${item.displayName}, ${item.vintage} (v${item.version})`);
  const generatedOn = now.toLocaleDateString('en-CA', { timeZone: TIME_ZONE });
  const blocks = selection.layout.flatMap((block) => buildBlocks(block, indicators, places));
  appendFieldNotes(blocks, indicators);

  const details = [...comparison.notes];
  const labels = new Map(indicators.map((indicator) => [indicator.key, indicator.label]));
  const shared = comparison.sharedIndicators
    .filter(({ datasets }) => datasets.some(({ id, indicator }) => labels.has(comparisonIndicatorKey({ datasetId: id, indicator }))))
    .map(({ label }) => label);
  if (shared.length) details.push(`Multiple datasets include ${shared.join(', ')}.`);
  for (const { primary, secondary, correlation, pairedRows } of comparison.relationships) {
    if (correlation == null) continue;
    details.push(`${labels.get(primary)} and ${labels.get(secondary)} have Pearson r = ${correlation.toFixed(2)} (${pairedRows} matched rows).`);
  }
  if (details.length) {
    blocks.push({ type: 'text', nodes: [
      { type: 'heading', level: 2, runs: [{ text: 'Comparison notes' }] },
      ...details.map((line) => ({ type: 'paragraph', runs: [{ text: line }] })),
    ] });
  }
  return {
    dataset,
    datasets,
    places,
    indicators,
    comparison,
    rowNoun,
    rowBased,
    containsPrivateData: datasets.some((item) => item.isPrivate),
    summaries: [],
    blocks,
    style: resolveReportStyle(dataset.reportStyle, selection.styleOverrides),
    showTitle: selection.showTitle,
    title: selection.title || (rowBased ? `${rowNoun} comparison` : describePlaces(places, selection.allRows && comparison.groupBy !== 'state')),
    subtitle: selection.subtitle || siteLabels.join(' · '),
    generatedOn,
    sourceLine: `Sources: ${datasets.map((item, index) => `${item.source} (${siteLabels[index]})`).join(' · ')}. Generated ${generatedOn}.`,
  };
}

function buildIndicatorRows(selectedIndicators, places, valuesByPlace) {
  const rows = [];
  for (const indicator of selectedIndicators) {
    const cells = [];
    for (const place of places) {
      const value = computeValue(indicator, valuesByPlace.get(place.id));
      cells.push({ value, display: formatValue(value, indicator) });
    }
    rows.push({ ...presentIndicator(indicator), cells });
  }
  return rows;
}

/** Parse a stored selection with the current schema, so older saved reports pick up new defaults. */
export function parseStoredSelection(storedSelection) {
  const parsedSelection = selectionSchema.safeParse(storedSelection);
  if (!parsedSelection.success) {
    throw new HttpError(422, `This saved report can no longer be built: ${parsedSelection.error.issues[0]?.message}`);
  }
  return parsedSelection.data;
}

export function listReports(query, user) {
  return reports.list(query, user);
}

export async function getReport(id, user) {
  const report = await reports.findById(id, user);
  if (!report) {
    throw new HttpError(404, 'Report not found');
  }
  return report;
}

/** Keep private datasets in place until a saved report's references are committed. */
function saveWithPrivateDatasets(report, save) {
  const privateIds = (report.datasets ?? [report.dataset])
    .filter(({ isPrivate }) => isPrivate)
    .map(({ id }) => id)
    .sort((a, b) => a - b);
  if (privateIds.length === 0) return save();

  return withTransaction(async (client) => {
    for (const id of privateIds) await client.lock(`dataset-curation:${id}`);
    if (!(await datasets.allExist(privateIds, client))) {
      throw new HttpError(409, 'A private dataset used by this report was deleted. Choose another dataset and try again.');
    }
    return save(client);
  });
}

export async function createReport({ title, selection }, user) {
  const builtReport = await buildReport(selection, { user });
  const storedSelection = pinComparisonFields(selection, builtReport);
  const isPrivate = usesPrivateData(builtReport);
  const report = {
    title,
    slug: isPrivate ? privateSlug() : await uniqueSlug(title),
    selection: storedSelection,
    createdBy: user.id,
    datasetId: builtReport.dataset.id,
    isPrivate,
  };
  const id = await saveWithPrivateDatasets(builtReport, (client) => reports.insert(report, client));
  await trackReportUsage('report_created', builtReport, storedSelection);
  return reports.findById(id, user);
}

export async function updateReport(id, { title, selection }, user) {
  const report = await getOwnedReport(id, user);
  const requestedSelection = selection ?? parseStoredSelection(report.selection);
  const builtReport = await buildReport(requestedSelection, { user });
  const nextSelection = pinComparisonFields(requestedSelection, builtReport);
  const nextTitle = title ?? report.title;
  const isPrivate = Boolean(report.is_private) || usesPrivateData(builtReport);
  const updatedReport = {
    title: nextTitle,
    // The address follows the name; an unchanged name keeps its address.
    slug: isPrivate
      ? (report.is_private && report.slug ? report.slug : privateSlug())
      : (nextTitle === report.title && report.slug ? report.slug : await uniqueSlug(nextTitle, id)),
    selection: nextSelection,
    datasetId: builtReport.dataset.id,
    isPrivate,
  };
  await saveWithPrivateDatasets(builtReport, (client) => reports.update(id, updatedReport, client));
  await trackReportUsage('report_updated', builtReport, nextSelection);
  return reports.findById(id, user);
}

/** Any signed-in user may duplicate a report; the copy belongs to them. */
export async function duplicateReport(id, user) {
  const report = await getReport(id, user);
  const requestedSelection = parseStoredSelection(report.selection);
  const builtReport = await buildReport(requestedSelection, { user });
  const selection = pinComparisonFields(requestedSelection, builtReport);
  const title = `${report.title} (copy)`.slice(0, 200);
  const isPrivate = Boolean(report.is_private) || usesPrivateData(builtReport);
  const copy = {
    title,
    slug: isPrivate ? privateSlug() : await uniqueSlug(title),
    selection,
    createdBy: user.id,
    datasetId: builtReport.dataset.id,
    isPrivate,
  };
  const copyId = await saveWithPrivateDatasets(builtReport, (client) => reports.insert(copy, client));
  await trackReportUsage('report_created', builtReport, selection);
  return reports.findById(copyId, user);
}

/** Store the actual fields used to build the report so later dataset defaults do not change it. */
function pinComparisonFields(selection, report) {
  if (report.comparison?.matchFields) {
    return { ...selection, comparison: { ...selection.comparison, matchFields: report.comparison.matchFields } };
  }
  if (!selection.comparison && !selection.compareBy && report.rowLabelKey) {
    return { ...selection, compareBy: report.rowLabelKey };
  }
  return selection;
}

/** A saved report with its current figures, for the interactive viewer at /explore/<slug>.html. */
export async function getReportView(slug, user) {
  const report = await reports.findBySlug(slug, user);
  if (!report) {
    throw new HttpError(404, 'Report not found');
  }
  const data = await buildReport(parseStoredSelection(report.selection), { user });
  return { report, data };
}

/** Readable and unique: "Hartford housing", then "Hartford housing 2", and so on. */
async function uniqueSlug(title, excludeId = null) {
  const base = createSlug(title);
  for (let attempt = 1; attempt <= 50; attempt++) {
    const candidate = attempt === 1 ? base : `${base}-${attempt}`;
    if (!(await reports.slugTaken(candidate, excludeId))) {
      return candidate;
    }
  }
  return `${base}-${Date.now().toString(36)}`;
}

export async function deleteReport(id, user) {
  await getOwnedReport(id, user);
  await reports.remove(id);
}

async function getOwnedReport(id, user) {
  const report = await getReport(id, user);
  if (report.created_by !== user.id) {
    throw new HttpError(403, 'Only the person who created this report can change it');
  }
  return report;
}

function usesPrivateData(report) {
  return Boolean(report.containsPrivateData || report.dataset.isPrivate);
}

function privateSlug() {
  return `report-${randomUUID()}`;
}

async function requireActiveDataset({ id, name, vintage }, user) {
  if (id) {
    const dataset = await requireAccessibleDataset(id, user, { activeOnly: true });
    if (dataset.name !== name || dataset.vintage !== vintage) throw new HttpError(400, 'Choose the dataset again');
    return dataset;
  }
  const dataset = await datasets.findActive(name, vintage);
  if (!dataset) {
    throw new HttpError(404, `No active version of "${name}" (${vintage}) is available`);
  }
  return dataset;
}

/** Indicator datasets compare registered Connecticut geographies. */
async function resolveObservationPlaces(selection, dataset) {
  const geography = reportGeography(selection.compareBy);
  if (geography) {
    const datasetPlaces = await observations.previewPlaces(dataset.id, { offset: 0, limit: 10000 });
    const eligible = datasetPlaces.filter((place) => place.geo_type === geography);
    const byName = new Map(eligible.map((place) => [place.name.toLowerCase(), place]));
    const places = selection.allRows ? eligible : selection.rows.map((name) => {
      const place = byName.get(name.toLowerCase());
      if (!place) throw new HttpError(400, `Choose a ${PLACE_GROUPS[geography].noun} in this dataset. “${name}” is unavailable.`);
      return place;
    });
    if (!places.length) throw new HttpError(400, `This dataset has no ${PLACE_GROUPS[geography].label.toLowerCase()} to compare.`);
    const statewide = selection.benchmark && datasetPlaces.find((place) => place.geo_type === 'state');
    return statewide ? [...places, statewide] : places;
  }
  let places;
  if (selection.allRows) {
    const datasetPlaces = await observations.previewPlaces(dataset.id, { offset: 0, limit: 10000 });
    places = datasetPlaces.filter((place) => place.geo_type !== 'state');
  } else {
    places = await findNamedPlaces(selection.rows);
  }
  if (selection.benchmark) {
    const state = await towns.findState();
    if (state) {
      places.push(state);
    }
  }
  return places;
}

async function findNamedPlaces(names) {
  const matchingPlaces = await towns.findByNames(names);
  const placesByName = new Map();
  const matchingNames = new Set();
  for (const place of matchingPlaces) {
    const lowerCaseName = place.name.toLowerCase();
    matchingNames.add(lowerCaseName);
    if (place.geo_type !== 'state') {
      placesByName.set(lowerCaseName, place);
    }
  }

  const places = [];
  for (const name of names) {
    const lowerCaseName = name.toLowerCase();
    const place = placesByName.get(lowerCaseName);
    if (place) {
      places.push(place);
      continue;
    }
    if (matchingNames.has(lowerCaseName)) {
      throw new HttpError(400, `${name} is the statewide row; use the statewide option instead`);
    }
    throw new HttpError(400, `"${name}" does not match any Connecticut town, county or planning region`);
  }
  return places;
}

async function resolveIndicators(selection, dataset) {
  const [definitions, indicatorKeys] = await Promise.all([
    indicators.list(),
    observations.indicatorKeys(dataset.id),
  ]);
  const availableIndicators = datasetIndicators(definitions, indicatorKeys);
  requireApprovedSelection(withoutCustomIndicators(selection), availableIndicators, dataset.approved_fields);
  const approvedIndicators = approvedDefinitions(availableIndicators, dataset.approved_fields);
  const customFields = buildCustomFields(selection, approvedIndicators);

  const indicatorsByKey = new Map();
  for (const indicator of availableIndicators) {
    indicatorsByKey.set(indicator.key, indicator);
  }
  for (const customField of customFields) {
    indicatorsByKey.set(customField.key, customField);
  }
  const customKeys = customIndicatorKeys(selection);
  const selectedIndicators = [];
  for (const key of selection.indicators) {
    if (customKeys.has(key) && !indicatorsByKey.has(key)) {
      throw new HttpError(400, `Custom indicator "${key}" is not defined`);
    }
    const indicator = indicatorsByKey.get(key);
    if (!indicator) {
      throw new HttpError(400, `Unknown indicator "${key}"`);
    }
    selectedIndicators.push(indicator);
  }
  return {
    selectedIndicators: applyFieldPresentation(selectedIndicators, { fields: dataset.presentation?.fields }, selection.fieldOverrides),
    approvedIndicators,
  };
}

/**
 * Every place in the dataset of the same kind as those compared (all towns, or all counties),
 * for summary benchmarks. Their values are added to valuesByPlace. null when no summary
 * asks for one.
 */
async function loadPlaceBenchmark(selection, dataset, comparedPlaces, valuesByPlace) {
  const wanted = (selection.customIndicators ?? []).some((custom) => isSummaryIndicator(custom)
    && custom.benchmark !== false && selection.indicators.includes(custom.key));
  if (!wanted || comparedPlaces.length === 0) {
    return null;
  }
  const types = new Set(comparedPlaces.map((place) => place.geo_type));
  const allPlaces = (await observations.previewPlaces(dataset.id, { offset: 0, limit: 10000 }))
    .filter((place) => types.has(place.geo_type));
  const missing = allPlaces.map((place) => place.id).filter((id) => !valuesByPlace.has(id));
  for (const [id, values] of await observations.valuesByTown(dataset.id, missing)) {
    valuesByPlace.set(id, values);
  }
  return { rows: allPlaces, ...benchmarkWording(allPlaces.length, placeNoun(allPlaces), true) };
}

/** "town" when every compared place is a town (or every one a county…), otherwise "place". */
function placeNoun(places) {
  const types = new Set(places.map((place) => place.geo_type));
  return types.size === 1 ? PLACE_GROUPS[[...types][0]]?.noun ?? 'place' : 'place';
}

/**
 * A chart layout block can expand into several charts to include all its measures.
 * Text is parsed once so the preview and PDF draw the same structure.
 */
function buildBlocks(block, rows, places) {
  switch (block.type) {
    case 'text': {
      const nodes = parseMarkup(block.text);
      return nodes.length > 0 ? [{ type: 'text', nodes }] : [];
    }
    case 'chart':
      return buildChartBlocks(block, rows, places);
    case 'table':
      return [{
        type: 'table',
        indicators: block.indicators.length > 0
          ? rows.filter((row) => block.indicators.includes(row.key))
          : rows,
      }];
    default:
      throw new Error(`Unknown block type ${block.type}`);
  }
}

