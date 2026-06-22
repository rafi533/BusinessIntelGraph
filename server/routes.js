const express = require('express');
const router = express.Router();
const db = require('./db');
const { scrapeUrl } = require('./scraper');
const { analyzeText } = require('./analyzer');
const { crawlSite } = require('./crawler');
const REL_TYPES = require('./rel-types');

// In-memory crawl job store
const crawlJobs = new Map();

// Save analysis results to DB; returns { entityIds, relIds }
function saveAnalysis(sourceId, analysis) {
  const entityIds = {};
  const relIds = [];

  for (const ent of (analysis.entities || [])) {
    const name = ent.name?.trim();
    const type = ent.type || 'other';
    if (!name) continue;

    let row = db.prepare('SELECT id FROM entities WHERE name = ? AND type = ?').get(name, type);
    if (!row) {
      const res = db.prepare(
        'INSERT INTO entities (name, type, description, properties) VALUES (?, ?, ?, ?)'
      ).run(name, type, ent.description || '', JSON.stringify(ent.properties || {}));
      entityIds[name] = res.lastInsertRowid;
    } else {
      entityIds[name] = row.id;
      if (ent.description) {
        db.prepare('UPDATE entities SET description = ?, updated_at = CURRENT_TIMESTAMP WHERE id = ?')
          .run(ent.description, row.id);
      }
    }

    db.prepare('INSERT OR IGNORE INTO source_entities (source_id, entity_id) VALUES (?, ?)')
      .run(sourceId, entityIds[name]);
  }

  for (const rel of (analysis.relationships || [])) {
    const srcId = entityIds[rel.source];
    const tgtId = entityIds[rel.target];
    if (!srcId || !tgtId) continue;

    const existing = db.prepare(
      'SELECT id FROM relationships WHERE source_id = ? AND target_id = ? AND type = ?'
    ).get(srcId, tgtId, rel.type);

    let relId;
    if (!existing) {
      const r = db.prepare(
        'INSERT INTO relationships (source_id, target_id, type, label, properties) VALUES (?, ?, ?, ?, ?)'
      ).run(srcId, tgtId, rel.type, rel.label || '', JSON.stringify({}));
      relId = r.lastInsertRowid;
    } else {
      db.prepare('UPDATE relationships SET weight = weight + 1 WHERE id = ?').run(existing.id);
      if (rel.label && !existing.label)
        db.prepare('UPDATE relationships SET label = ? WHERE id = ?').run(rel.label, existing.id);
      relId = existing.id;
    }

    // Track which source produced this relationship
    db.prepare('INSERT OR IGNORE INTO source_relationships (source_id, relationship_id) VALUES (?, ?)')
      .run(sourceId, relId);
    relIds.push(relId);
  }

  return { entityIds, relIds };
}

// POST /api/ingest/url
router.post('/ingest/url', async (req, res) => {
  const { url } = req.body;
  if (!url) return res.status(400).json({ error: 'URL נדרש' });

  // Set long timeout for scraping + AI analysis
  req.setTimeout(120000);
  res.setTimeout(120000);

  try {
    const { title, text } = await scrapeUrl(url);
    if (!text || text.length < 50) {
      return res.status(400).json({ error: 'לא הצלחתי לחלץ תוכן מהדף. נסה להדביק את הטקסט ידנית.' });
    }
    const analysis = await analyzeText(text, title);

    const sourceRes = db.prepare(
      'INSERT INTO sources (url, title, raw_text, analysis) VALUES (?, ?, ?, ?)'
    ).run(url, title, text.substring(0, 50000), JSON.stringify(analysis));

    saveAnalysis(sourceRes.lastInsertRowid, analysis);

    res.json({ success: true, sourceId: sourceRes.lastInsertRowid, title, summary: analysis.summary });
  } catch (err) {
    console.error('[ingest/url]', err.message);
    res.status(500).json({ error: err.message });
  }
});

// POST /api/ingest/text
router.post('/ingest/text', async (req, res) => {
  const { text, title } = req.body;
  if (!text) return res.status(400).json({ error: 'טקסט נדרש' });

  try {
    const analysis = await analyzeText(text, title);

    const sourceRes = db.prepare(
      'INSERT INTO sources (url, title, raw_text, analysis) VALUES (?, ?, ?, ?)'
    ).run(null, title || 'טקסט ידני', text.substring(0, 50000), JSON.stringify(analysis));

    saveAnalysis(sourceRes.lastInsertRowid, analysis);

    res.json({ success: true, sourceId: sourceRes.lastInsertRowid, title: title || 'טקסט ידני', summary: analysis.summary });
  } catch (err) {
    console.error(err);
    res.status(500).json({ error: err.message });
  }
});

// POST /api/entity - add manual entity
router.post('/entity', (req, res) => {
  const { name, type, description, properties } = req.body;
  if (!name || !type) return res.status(400).json({ error: 'שם וסוג נדרשים' });

  try {
    let row = db.prepare('SELECT id FROM entities WHERE name = ? AND type = ?').get(name, type);
    if (row) {
      db.prepare('UPDATE entities SET description = ?, properties = ?, updated_at = CURRENT_TIMESTAMP WHERE id = ?')
        .run(description || '', JSON.stringify(properties || {}), row.id);
      return res.json({ success: true, id: row.id, updated: true });
    }
    const result = db.prepare(
      'INSERT INTO entities (name, type, description, properties) VALUES (?, ?, ?, ?)'
    ).run(name, type, description || '', JSON.stringify(properties || {}));
    res.json({ success: true, id: result.lastInsertRowid });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// POST /api/relationship - add manual relationship
router.post('/relationship', (req, res) => {
  const { sourceId, targetId, type, label } = req.body;
  if (!sourceId || !targetId || !type) return res.status(400).json({ error: 'חסרים פרמטרים' });

  try {
    const existing = db.prepare(
      'SELECT id FROM relationships WHERE source_id = ? AND target_id = ? AND type = ?'
    ).get(sourceId, targetId, type);

    if (existing) return res.json({ success: true, id: existing.id, existing: true });

    const result = db.prepare(
      'INSERT INTO relationships (source_id, target_id, type, label) VALUES (?, ?, ?, ?)'
    ).run(sourceId, targetId, type, label || '');
    res.json({ success: true, id: result.lastInsertRowid });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// GET /api/graph - return full graph data
router.get('/graph', (req, res) => {
  const { filter_type, search } = req.query;

  let entityQuery = 'SELECT * FROM entities';
  const params = [];

  if (filter_type && filter_type !== 'all') {
    entityQuery += ' WHERE type = ?';
    params.push(filter_type);
  }

  if (search) {
    entityQuery += (params.length ? ' AND' : ' WHERE') + ' (name LIKE ? OR description LIKE ?)';
    params.push(`%${search}%`, `%${search}%`);
  }

  const entities = db.prepare(entityQuery).all(...params);
  const entityIds = new Set(entities.map(e => e.id));

  const relationships = db.prepare('SELECT * FROM relationships').all()
    .filter(r => entityIds.has(r.source_id) && entityIds.has(r.target_id));

  const nodes = entities.map(e => ({
    id: e.id,
    label: e.name,
    type: e.type,
    description: e.description,
    properties: JSON.parse(e.properties || '{}'),
    created_at: e.created_at
  }));

  const edges = relationships.map(r => ({
    id: r.id,
    from: r.source_id,
    to: r.target_id,
    type: r.type,
    label: r.label,
    weight: r.weight
  }));

  res.json({ nodes, edges });
});

// GET /api/entity/:id - entity details + connections
router.get('/entity/:id', (req, res) => {
  const entity = db.prepare('SELECT * FROM entities WHERE id = ?').get(req.params.id);
  if (!entity) return res.status(404).json({ error: 'לא נמצא' });

  const outgoing = db.prepare(`
    SELECT r.*, e.name as target_name, e.type as target_type
    FROM relationships r JOIN entities e ON r.target_id = e.id
    WHERE r.source_id = ?
  `).all(entity.id);

  const incoming = db.prepare(`
    SELECT r.*, e.name as source_name, e.type as source_type
    FROM relationships r JOIN entities e ON r.source_id = e.id
    WHERE r.target_id = ?
  `).all(entity.id);

  const sources = db.prepare(`
    SELECT s.id, s.url, s.title, s.created_at
    FROM sources s JOIN source_entities se ON s.id = se.source_id
    WHERE se.entity_id = ?
  `).all(entity.id);

  res.json({
    ...entity,
    properties: JSON.parse(entity.properties || '{}'),
    outgoing,
    incoming,
    sources
  });
});

// DELETE /api/entity/:id
router.delete('/entity/:id', (req, res) => {
  db.prepare('DELETE FROM source_entities WHERE entity_id = ?').run(req.params.id);
  db.prepare('DELETE FROM relationships WHERE source_id = ? OR target_id = ?').run(req.params.id, req.params.id);
  db.prepare('DELETE FROM entities WHERE id = ?').run(req.params.id);
  res.json({ success: true });
});

// DELETE /api/relationship/:id
router.delete('/relationship/:id', (req, res) => {
  db.prepare('DELETE FROM relationships WHERE id = ?').run(req.params.id);
  res.json({ success: true });
});

// GET /api/sources
router.get('/sources', (req, res) => {
  const sources = db.prepare('SELECT id, url, title, created_at FROM sources ORDER BY created_at DESC').all();
  res.json(sources);
});

// GET /api/stats
router.get('/stats', (req, res) => {
  const entityCount = db.prepare('SELECT COUNT(*) as c FROM entities').get().c;
  const relCount = db.prepare('SELECT COUNT(*) as c FROM relationships').get().c;
  const sourceCount = db.prepare('SELECT COUNT(*) as c FROM sources').get().c;
  const byType = db.prepare('SELECT type, COUNT(*) as c FROM entities GROUP BY type').all();
  res.json({ entityCount, relCount, sourceCount, byType });
});

// GET /api/rel-types — return the finite relationship type list
router.get('/rel-types', (req, res) => res.json(REL_TYPES));

// POST /api/merge — merge entity B into entity A
// All relationships pointing to/from B are re-wired to A, then B is deleted
router.post('/merge', (req, res) => {
  const keepId  = parseInt(req.body.keepId,  10);
  const removeId = parseInt(req.body.removeId, 10);
  if (!keepId || !removeId || keepId === removeId)
    return res.status(400).json({ error: 'keepId ו-removeId נדרשים ושונים' });

  try {
    db.transaction(() => {
      // Re-wire outgoing edges from removeId to keepId (skip self-loops)
      db.prepare(`
        UPDATE relationships SET source_id = ?
        WHERE source_id = ? AND target_id != ?
      `).run(keepId, removeId, keepId);

      // Re-wire incoming edges to removeId → keepId (skip self-loops)
      db.prepare(`
        UPDATE relationships SET target_id = ?
        WHERE target_id = ? AND source_id != ?
      `).run(keepId, removeId, keepId);

      // Remove any self-loops that may have been created
      db.prepare(`
        DELETE FROM relationships WHERE source_id = target_id
      `).run();

      // Remove duplicate edges (same source, target, type) — keep lowest id
      db.prepare(`
        DELETE FROM relationships WHERE id NOT IN (
          SELECT MIN(id) FROM relationships GROUP BY source_id, target_id, type
        )
      `).run();

      // Migrate source_entities links
      db.prepare(`
        INSERT OR IGNORE INTO source_entities (source_id, entity_id)
        SELECT source_id, ? FROM source_entities WHERE entity_id = ?
      `).run(keepId, removeId);

      // Delete removed entity
      db.prepare('DELETE FROM source_entities WHERE entity_id = ?').run(removeId);
      db.prepare('DELETE FROM entities WHERE id = ?').run(removeId);
    })();

    res.json({ success: true });
  } catch (err) {
    console.error('[merge]', err.message);
    res.status(500).json({ error: err.message });
  }
});

// DELETE /api/orphans — delete all entities with zero connections
router.delete('/orphans', (req, res) => {
  try {
    const orphans = db.prepare(`
      SELECT id FROM entities
      WHERE id NOT IN (SELECT source_id FROM relationships)
        AND id NOT IN (SELECT target_id FROM relationships)
    `).all();

    const ids = orphans.map(o => o.id);
    if (ids.length) {
      const placeholders = ids.map(() => '?').join(',');
      db.prepare(`DELETE FROM source_entities WHERE entity_id IN (${placeholders})`).run(...ids);
      db.prepare(`DELETE FROM entities WHERE id IN (${placeholders})`).run(...ids);
    }

    res.json({ success: true, removed: ids.length });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// DELETE /api/source/:id — remove source and cascade-delete relationships/entities it uniquely created
router.delete('/source/:id', (req, res) => {
  const sourceId = parseInt(req.params.id, 10);
  try {
    db.transaction(() => {
      // 1. Find relationships that ONLY this source references
      const orphanRels = db.prepare(`
        SELECT sr.relationship_id FROM source_relationships sr
        WHERE sr.source_id = ?
          AND NOT EXISTS (
            SELECT 1 FROM source_relationships sr2
            WHERE sr2.relationship_id = sr.relationship_id AND sr2.source_id != ?
          )
      `).all(sourceId, sourceId);

      const orphanRelIds = orphanRels.map(r => r.relationship_id);

      if (orphanRelIds.length) {
        const ph = orphanRelIds.map(() => '?').join(',');
        db.prepare(`DELETE FROM source_relationships WHERE relationship_id IN (${ph})`).run(...orphanRelIds);
        db.prepare(`DELETE FROM relationships WHERE id IN (${ph})`).run(...orphanRelIds);
      }

      // Remove source_relationships entries for this source
      db.prepare('DELETE FROM source_relationships WHERE source_id = ?').run(sourceId);

      // 2. Find entities that ONLY this source references AND now have no connections
      const orphanEnts = db.prepare(`
        SELECT se.entity_id FROM source_entities se
        WHERE se.source_id = ?
          AND NOT EXISTS (
            SELECT 1 FROM source_entities se2
            WHERE se2.entity_id = se.entity_id AND se2.source_id != ?
          )
          AND NOT EXISTS (
            SELECT 1 FROM relationships r
            WHERE r.source_id = se.entity_id OR r.target_id = se.entity_id
          )
      `).all(sourceId, sourceId);

      const orphanEntIds = orphanEnts.map(e => e.entity_id);
      if (orphanEntIds.length) {
        const ph = orphanEntIds.map(() => '?').join(',');
        db.prepare(`DELETE FROM source_entities WHERE entity_id IN (${ph})`).run(...orphanEntIds);
        db.prepare(`DELETE FROM entities WHERE id IN (${ph})`).run(...orphanEntIds);
      }

      // 3. Remove remaining source_entities and the source itself
      db.prepare('DELETE FROM source_entities WHERE source_id = ?').run(sourceId);

      // If it was a site crawl source, also update crawl_sites
      db.prepare('DELETE FROM sources WHERE id = ?').run(sourceId);

      res.json({ success: true, removedRels: orphanRelIds.length, removedEnts: orphanEntIds.length });
    })();
  } catch (err) {
    console.error('[delete source]', err.message);
    res.status(500).json({ error: err.message });
  }
});

// POST /api/ingest/site — start a full site crawl (async, returns jobId)
router.post('/ingest/site', async (req, res) => {
  const { url, depth = 2, maxPages = 40 } = req.body;
  if (!url) return res.status(400).json({ error: 'URL נדרש' });

  const jobId = Date.now().toString(36) + Math.random().toString(36).slice(2, 6);
  const job = {
    id: jobId, url, depth, status: 'running',
    log: [], done: 0, total: 0, sourceIds: [],
    startedAt: Date.now(),
  };
  crawlJobs.set(jobId, job);

  // Run in background
  (async () => {
    try {
      const pages = await crawlSite(url, {
        depth,
        maxPages: Math.min(Number(maxPages), 100),
        onProgress: ({ msg, done, total }) => {
          job.log.push(msg);
          if (job.log.length > 200) job.log.shift();
          job.done = done;
          job.total = total;
        },
      });

      job.log.push(`✓ סריקה הושלמה — ${pages.length} עמודים`);
      job.status = 'analyzing';
      job.total = pages.length;
      job.done = 0;

      for (const page of pages) {
        try {
          const analysis = await analyzeText(page.text, page.title);
          const sourceRes = db.prepare(
            'INSERT INTO sources (url, title, raw_text, analysis) VALUES (?, ?, ?, ?)'
          ).run(page.url, page.title, page.text.substring(0, 50000), JSON.stringify(analysis));

          saveAnalysis(sourceRes.lastInsertRowid, analysis);
          job.sourceIds.push(sourceRes.lastInsertRowid);
          job.done++;
          job.log.push(`✓ נותח: ${page.title}`);
        } catch (err) {
          job.log.push(`⚠ שגיאה בניתוח ${page.title}: ${err.message}`);
          job.done++;
        }
      }

      job.status = 'done';
      job.log.push(`🎉 הושלם! ${job.sourceIds.length} מקורות נוספו לגרף`);
    } catch (err) {
      job.status = 'error';
      job.error = err.message;
      job.log.push(`❌ שגיאה: ${err.message}`);
    }
  })();

  res.json({ jobId });
});

// GET /api/crawl/status/:jobId — poll crawl job progress
router.get('/crawl/status/:jobId', (req, res) => {
  const job = crawlJobs.get(req.params.jobId);
  if (!job) return res.status(404).json({ error: 'Job לא נמצא' });
  res.json({
    status: job.status,
    done: job.done,
    total: job.total,
    log: job.log.slice(-30), // last 30 lines
    sourceIds: job.sourceIds,
    error: job.error,
  });
});

// GET /api/export — export full graph as JSON
router.get('/export', (req, res) => {
  const entities = db.prepare('SELECT * FROM entities').all().map(e => ({
    ...e, properties: JSON.parse(e.properties || '{}')
  }));
  const relationships = db.prepare('SELECT * FROM relationships').all().map(r => ({
    ...r, properties: JSON.parse(r.properties || '{}')
  }));
  const sources = db.prepare('SELECT id, url, title, created_at FROM sources').all();

  const payload = {
    exported_at: new Date().toISOString(),
    entities,
    relationships,
    sources,
  };

  res.setHeader('Content-Type', 'application/json');
  res.setHeader('Content-Disposition', `attachment; filename="intel-graph-${Date.now()}.json"`);
  res.json(payload);
});

// GET /api/export/csv — export as CSV (two files zipped is complex; return combined TSV)
router.get('/export/csv', (req, res) => {
  const entities = db.prepare('SELECT * FROM entities').all();
  const rels = db.prepare(`
    SELECT r.id, e1.name as source, e2.name as target, r.type, r.label
    FROM relationships r
    JOIN entities e1 ON r.source_id = e1.id
    JOIN entities e2 ON r.target_id = e2.id
  `).all();

  const esc = v => `"${String(v || '').replace(/"/g, '""')}"`;

  let csv = '=== ENTITIES ===\r\n';
  csv += 'ID,שם,סוג,תיאור\r\n';
  entities.forEach(e => { csv += [e.id, esc(e.name), esc(e.type), esc(e.description)].join(',') + '\r\n'; });

  csv += '\r\n=== RELATIONSHIPS ===\r\n';
  csv += 'ID,מקור,יעד,סוג,תיאור\r\n';
  rels.forEach(r => { csv += [r.id, esc(r.source), esc(r.target), esc(r.type), esc(r.label)].join(',') + '\r\n'; });

  res.setHeader('Content-Type', 'text/csv; charset=utf-8');
  res.setHeader('Content-Disposition', `attachment; filename="intel-graph-${Date.now()}.csv"`);
  res.send('﻿' + csv); // BOM for Excel Hebrew support
});

module.exports = router;
