const Anthropic = require('@anthropic-ai/sdk');

let client = null;
function getClient() {
  if (!client && process.env.ANTHROPIC_API_KEY) {
    client = new Anthropic({ apiKey: process.env.ANTHROPIC_API_KEY });
  }
  return client;
}

const REL_TYPES = require('./rel-types');

async function analyzeText(text, sourceTitle = '') {
  const ai = getClient();

  if (!ai) {
    return fallbackAnalysis(text, sourceTitle);
  }

  const cleanText = text
  .substring(0, 8000)
  .replace(/\\/g, '')
  .replace(/"/g, "'")
  .replace(/[\x00-\x1f\x7f]/g, ' ');

const relTypeIds = REL_TYPES.map(r => r.id).join('|');
const relTypeDesc = REL_TYPES.map(r => `  ${r.id} = ${r.en}`).join('\n');

const prompt = `You are a business intelligence analyst. Analyze this text and extract entities and meaningful relationships.

TEXT:
${cleanText}

Return ONLY valid JSON (no markdown, no explanation):
{
  "entities": [
    {"name": "Entity Name", "type": "person|company|bank|fund|government|location|product|event|other", "description": "short factual description, no double quotes"}
  ],
  "relationships": [
    {"source": "Source Name", "target": "Target Name", "type": "${relTypeIds}", "label": "short Hebrew label"}
  ],
  "summary": "one paragraph summary, no double quotes"
}

RELATIONSHIP TYPES (only use these, skip trivial mentions like visits/meetings with no business outcome):
${relTypeDesc}

RULES:
- Only extract SIGNIFICANT relationships with real business/strategic/financial meaning
- Skip: casual mentions, one-time events, vague associations
- Entity names: use EXACTLY as in text
- No double quotes inside string values
- Valid JSON only`;

  try {
    const response = await ai.messages.create({
      model: 'claude-sonnet-4-6',
      max_tokens: 4000,
      messages: [{ role: 'user', content: prompt }]
    });

    const content = response.content[0].text.trim();

    // Extract JSON block
    const jsonMatch = content.match(/\{[\s\S]*\}/);
    if (!jsonMatch) throw new Error('No JSON in response');

    let jsonStr = jsonMatch[0];

    // Fix common JSON issues from LLM output:
    // 1. Remove control characters inside strings
    jsonStr = jsonStr.replace(/[\x00-\x08\x0b\x0c\x0e-\x1f]/g, ' ');
    // 2. Fix unescaped newlines inside string values
    jsonStr = jsonStr.replace(/"([^"\\]*)\\?[\n\r]+([^"\\]*)"/g, (m, a, b) => `"${a} ${b}"`);

    try {
      return JSON.parse(jsonStr);
    } catch (parseErr) {
      // Last resort: try to extract with a lenient approach
      const entitiesMatch = jsonStr.match(/"entities"\s*:\s*(\[[\s\S]*?\])\s*,/);
      const relsMatch = jsonStr.match(/"relationships"\s*:\s*(\[[\s\S]*?\])\s*[,}]/);
      const summaryMatch = jsonStr.match(/"summary"\s*:\s*"([^"]+)"/);

      const entities = entitiesMatch ? JSON.parse(entitiesMatch[1].replace(/[\x00-\x1f]/g, ' ')) : [];
      const relationships = relsMatch ? JSON.parse(relsMatch[1].replace(/[\x00-\x1f]/g, ' ')) : [];
      const summary = summaryMatch ? summaryMatch[1] : sourceTitle;

      return { entities, relationships, summary };
    }
  } catch (err) {
    console.error('AI analysis error:', err.message);
    return fallbackAnalysis(text, sourceTitle);
  }
}

function fallbackAnalysis(text, title) {
  return {
    entities: [],
    relationships: [],
    summary: title || 'מידע שנוסף ידנית'
  };
}

module.exports = { analyzeText };
