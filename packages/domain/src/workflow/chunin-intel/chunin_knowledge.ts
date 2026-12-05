'use strict';

import { dbFacade as db } from '@konoha/kernel';
import { loadPersonaMemory } from '../../host_bridges.js';

const personaMemory = loadPersonaMemory();

interface SaveChuninKnowledgeOptions {
  title?: string;
  content: string;
  libraryName?: string;
  query?: string;
  sourceUrls?: string[];
  projectPath?: string | null;
  sessionId?: string | null;
  dbPath?: string | null;
  importance?: number;
  tags?: string;
}

interface FindChuninKnowledgeOptions {
  query?: string;
  libraryName?: string;
  projectPath?: string | null;
  sessionId?: string | null;
  limit?: number;
  dbPath?: string | null;
}

interface RecordChuninReportOptions {
  summary?: string;
  learnings?: unknown[];
  validation?: unknown[];
  filesCreated?: string[];
  filesModified?: string[];
  projectPath?: string | null;
  sessionId?: string | null;
  dbPath?: string | null;
}

function saveChuninKnowledge({
  title,
  content,
  libraryName = '',
  query = '',
  sourceUrls = [],
  projectPath = null,
  sessionId = null,
  dbPath = null,
  importance = 3,
  tags = ''
}: SaveChuninKnowledgeOptions): string | null {
  if (!content || typeof content !== 'string' || !content.trim()) {
    return null;
  }

  const cleanContent = content.trim();
  const targetDbPath = dbPath || db.DB_PATH;
  const pPath = projectPath || process.cwd();

  let formattedContent = cleanContent;
  if (Array.isArray(sourceUrls) && sourceUrls.length > 0) {
    formattedContent += `\n\n### References & Sources\n${sourceUrls.map((u) => `- ${u}`).join('\n')}`;
  }

  if (personaMemory.memoryContentExists({
    content: formattedContent,
    agentName: 'chunin',
    projectPath: pPath,
    dbPath: targetDbPath
  })) {
    return null;
  }

  const cleanTitle = title || (libraryName ? `Chunin Research: ${libraryName}` : `Chunin Knowledge: ${query || 'Intelligence'}`);
  const tagList: string[] = [];
  if (libraryName) tagList.push(libraryName.toLowerCase());
  if (query) tagList.push(query.toLowerCase());
  if (tags) tagList.push(tags);
  tagList.push('chunin', 'knowledge', 'reference');
  if (Array.isArray(sourceUrls) && sourceUrls.length > 0) {
    tagList.push('verified-source');
  }

  const hasUrls = Array.isArray(sourceUrls) && sourceUrls.length > 0;
  return personaMemory.saveMemory({
    agentName: 'chunin',
    content: formattedContent,
    title: cleanTitle,
    memoryType: 'knowledge',
    domain: 'knowledge',
    sourceType: hasUrls ? 'web_citation' : 'chunin',
    sourceRef: hasUrls ? sourceUrls.join(', ') : '',
    creatorAgent: 'chunin',
    verificationStatus: hasUrls ? 'confirmed' : 'unverified',
    confidence: hasUrls ? 0.9 : 0.65,
    importance,
    projectPath: pPath,
    sessionId,
    dbPath: targetDbPath,
    tags: Array.from(new Set(tagList)).join(',')
  });
}

function findSimilarChuninKnowledge({
  query = '',
  libraryName = '',
  projectPath = null,
  sessionId = null,
  limit = 5,
  dbPath = null
}: FindChuninKnowledgeOptions): unknown[] {
  const targetDbPath = dbPath || db.DB_PATH;
  const pPath = projectPath || process.cwd();
  const searchTerms = [query, libraryName].filter(Boolean).join(' ').trim();

  if (!searchTerms) {
    const listed = personaMemory.listMemories('chunin', 'knowledge', pPath, null, sessionId, limit, targetDbPath);
    return Array.isArray(listed) ? listed : [];
  }

  const results = personaMemory.queryMemories({
    agentName: 'chunin',
    query: searchTerms,
    memoryType: 'knowledge',
    projectPath: pPath,
    sessionId,
    limit,
    allSessions: true,
    dbPath: targetDbPath
  });

  return Array.isArray(results) ? results : [];
}

function recordChuninReport({
  summary,
  learnings = [],
  validation = [],
  filesCreated = [],
  filesModified = [],
  projectPath = null,
  sessionId = null,
  dbPath = null
}: RecordChuninReportOptions): string[] {
  const pPath = projectPath || process.cwd();
  const targetDbPath = dbPath || db.DB_PATH;
  const savedIds: string[] = [];

  const sourceUrls: string[] = [];
  if (Array.isArray(validation)) {
    for (const v of validation) {
      if (typeof v === 'string' && (v.startsWith('http://') || v.startsWith('https://'))) {
        sourceUrls.push(v);
      }
    }
  }

  if (summary && typeof summary === 'string' && summary.trim()) {
    let summaryText = summary;
    if (Array.isArray(filesCreated) && filesCreated.length > 0) {
      summaryText += `\nFiles created: ${filesCreated.join(', ')}`;
    }
    if (Array.isArray(filesModified) && filesModified.length > 0) {
      summaryText += `\nFiles modified: ${filesModified.join(', ')}`;
    }
    const memoryId = saveChuninKnowledge({
      title: `Chunin Research: ${summary.slice(0, 60)}`,
      content: summaryText,
      sourceUrls,
      projectPath: pPath,
      sessionId,
      dbPath: targetDbPath,
      importance: 3
    });
    if (memoryId) savedIds.push(memoryId);
  }

  if (Array.isArray(learnings)) {
    for (const item of learnings) {
      if (item && typeof item === 'string' && item.trim()) {
        const memoryId = saveChuninKnowledge({
          title: `Chunin Reference: ${item.slice(0, 50)}`,
          content: item,
          sourceUrls,
          projectPath: pPath,
          sessionId,
          dbPath: targetDbPath,
          importance: 2
        });
        if (memoryId) savedIds.push(memoryId);
      }
    }
  }

  return savedIds;
}

export = {
  saveChuninKnowledge,
  findSimilarChuninKnowledge,
  recordChuninReport
};
