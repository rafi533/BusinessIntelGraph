// Finite list of meaningful BI relationship types
// Each has: id, label (Hebrew), description, color hint
const REL_TYPES = [
  { id: 'owns',          he: 'מחזיק ב',          en: 'Owns / holds stake in',              cat: 'ownership'  },
  { id: 'invested_in',   he: 'השקיע ב',           en: 'Invested in',                        cat: 'ownership'  },
  { id: 'founded',       he: 'ייסד',              en: 'Founded / co-founded',               cat: 'ownership'  },
  { id: 'acquired',      he: 'רכש את',            en: 'Acquired / bought',                  cat: 'ownership'  },
  { id: 'subsidiary_of', he: 'חברת בת של',        en: 'Subsidiary / division of',           cat: 'structure'  },
  { id: 'merged_with',   he: 'התמזג עם',          en: 'Merged with',                        cat: 'structure'  },
  { id: 'board_member',  he: 'חבר דירקטוריון',    en: 'Board member of',                    cat: 'role'       },
  { id: 'ceo_of',        he: 'מנכ"ל של',          en: 'CEO / executive of',                 cat: 'role'       },
  { id: 'employed_by',   he: 'מועסק ב',           en: 'Employed by / works at',             cat: 'role'       },
  { id: 'funded_by',     he: 'ממומן על ידי',      en: 'Funded / financed by',               cat: 'finance'    },
  { id: 'partner_of',    he: 'שותף עסקי',         en: 'Business partner / JV',              cat: 'business'   },
  { id: 'supplies_to',   he: 'ספק של',            en: 'Supplier / vendor to',               cat: 'business'   },
  { id: 'client_of',     he: 'לקוח של',           en: 'Customer / client of',               cat: 'business'   },
  { id: 'competitor_of', he: 'מתחרה של',          en: 'Competitor of',                      cat: 'business'   },
  { id: 'regulates',     he: 'מפקח על',           en: 'Regulates / oversees',               cat: 'regulatory' },
  { id: 'sanctioned',    he: 'הוטלו עליו סנקציות',en: 'Under sanctions from',               cat: 'regulatory' },
  { id: 'allied_with',   he: 'בעל ברית',          en: 'Strategic ally / defense partner',   cat: 'strategic'  },
  { id: 'located_in',    he: 'ממוקם ב',           en: 'Located / headquartered in',         cat: 'geo'        },
];

module.exports = REL_TYPES;
