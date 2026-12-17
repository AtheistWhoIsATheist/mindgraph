import type { EdgeStatus, EdgeType, NodeType } from '../schema';

export interface SampleSourceSpec {
  filename: string;
  title: string;
  thinker: string;
  tradition: string;
  language: string;
  translator: string | null;
  year: number;
  publisher: string;
  content: string;
}

export interface SampleNodeSpec {
  id: string;
  type: NodeType;
  label: string;
  canonical_key: string;
  data: Record<string, unknown>;
  provisional?: boolean;
}

export interface SampleEdgeSpec {
  type: EdgeType;
  from: string;
  to: string;
  status: EdgeStatus;
  sourceFilename: string;
  verbatimSpans: string[];
  warrant: string | null;
  scope_note: string | null;
  contest_note: string | null;
  confidence: number;
  translated?: boolean;
  translator?: string | null;
}

export const SAMPLE_SOURCES: SampleSourceSpec[] = [
  {
    filename: 'nishitani-1982-religion-and-nothingness.md',
    title: 'Religion and Nothingness (Shūkyō to wa nanika)',
    thinker: 'Nishitani Keiji',
    tradition: 'Kyoto School',
    language: 'en',
    translator: 'Jan Van Bragt',
    year: 1982,
    publisher: 'University of California Press',
    content: `# Religion and Nothingness — Nishitani Keiji (1982, tr. Jan Van Bragt)

## Chapter 1: What Is Religion?

Nishitani opens by examining how modern European nihilism strips away objective grounds of meaning and leaves consciousness confronting an abyss of relative nothingness.

> Nihilism, for Nietzsche, is not a conclusion but a horizon that withdraws as it is approached, and this withdrawal is itself the sign of a question left unasked.

In this diagnosis, the field of nihility (kyomu) negates being while still standing over against being as a negative mirror. Nishitani argues that Western nihilism stops halfway because it treats nothingness as an absence opposed to existence.

## Chapter 3: The Standpoint of Śūnyatā

Moving beyond relative nihility requires turning from the field of consciousness to the field of absolute emptiness (śūnyatā / kū).

> Emptiness is not a vacuum standing over against being, nor a dark void swallowing things, but the open field on which each being comes into its own self-nature precisely through its non-substantiality.

Nishitani draws a sharp distinction between relative nothingness (nihility) and absolute nothingness (śūnyatā): whereas nihility still reifies nothingness as a negation of being, śūnyatā empties emptiness itself so that form and emptiness interpenetrate without duality.

## Chapter 4: Śūnyatā and Time

Addressing Martin Heidegger's phenomenology of Angst and das Nichts, Nishitani observes that Heidegger's account of nothingness discloses the groundlessness of Dasein, yet remains tethered to the horizon of Being as its correlative foil.

> Wherever nothingness is still conceived as the reverse side of being, the subject has not yet broken through to the standpoint where emptiness is identical with the concrete suchness of things.
`,
  },
  {
    filename: 'heidegger-1929-what-is-metaphysics.md',
    title: 'What Is Metaphysics? (Was ist Metaphysik?)',
    thinker: 'Martin Heidegger',
    tradition: 'Continental Phenomenology',
    language: 'en',
    translator: 'David Farrell Krell',
    year: 1929,
    publisher: 'Vittorio Klostermann / Harper',
    content: `# What Is Metaphysics? — Martin Heidegger (1929, tr. David Farrell Krell)

## The Unfolding of a Metaphysical Inquiry

The sciences concern themselves exclusively with beings and want to know nothing of the nothing. Yet at the very moment science dismisses the nothing as a logical negation, it relies on that very boundary to delimit its domain.

> The nothing itself nihilates; it is neither an object nor any being at all, and it is not merely the negation of the totality of beings achieved by the intellect.

## The Fundamental Mood of Angst

In the fundamental attunement of anxiety (Angst), beings as a whole slip away and leave Dasein suspended without any ontic hold.

> Anxiety reveals the nothing because in it beings as a whole slip away from us, leaving only pure Da-sein held out into the nothing without any ground to grasp.

Heidegger critiques classical onto-theology for equating Being with a highest causal entity, thereby forgetting the ontological difference between Being (Sein) and beings (Seiendes).

## The Ontological Difference and Groundlessness

Because Dasein is held out into the nothing, metaphysics belongs to human nature itself rather than to an academic sub-discipline.

> Being and the nothing do belong together, not because both agree in their indeterminateness and immediacy, but rather because Being itself is essentially finite and reveals itself only in the transcendence of Dasein held out into the nothing.
`,
  },
  {
    filename: 'nagarjuna-mulamadhyamakakarika-ch24.md',
    title: 'Mūlamadhyamakakārikā — Chapter 24 (Examination of the Four Noble Truths)',
    thinker: 'Nāgārjuna',
    tradition: 'Madhyamaka Buddhism',
    language: 'en',
    translator: 'Jay L. Garfield',
    year: 1995,
    publisher: 'Oxford University Press',
    content: `# Mūlamadhyamakakārikā (Chapter 24) — Nāgārjuna (tr. Jay L. Garfield)

## The Objection of Nihilism

An interlocutor objects that if all phenomena are empty of inherent existence (svabhāva), then arising and ceasing would be impossible and the Four Noble Truths would collapse into sheer nihilism.

> If all of this is empty, neither arising nor ceasing exists, and from this it would follow that the Four Noble Truths do not exist.

## Dependent Origination as Emptiness

Nāgārjuna inverts the objection: far from destroying causality and ethical intelligibility, emptiness is the sole condition under which dependent origination (pratītyasamutpāda) functions. If phenomena possessed fixed inherent essence (svabhāva), nothing could ever change, arise, or be transformed.

> Whatever is dependently co-arisen, that is explained to be emptiness; that, being a dependent designation, is itself the middle way.

## The Two Truths Distinction

Nāgārjuna articulates the distinction between conventional truth (saṃvṛti-satya) and ultimate truth (paramārtha-satya), insisting that ultimate emptiness cannot be taught apart from conventional linguistic practice.

> Without a foundation in the conventional truth, the significance of the ultimate cannot be taught; without understanding the significance of the ultimate, liberation is not achieved.
`,
  },
  {
    filename: 'eckhart-german-sermons-predigt-52.md',
    title: 'German Sermons — Predigt 52 (Beati pauperes spiritu)',
    thinker: 'Meister Eckhart',
    tradition: 'Christian Apophatic Mysticism',
    language: 'en',
    translator: 'Maurice O’C. Walshe',
    year: 1979,
    publisher: 'Watkins / Crossroad',
    content: `# German Sermons — Predigt 52 — Meister Eckhart (tr. Maurice Walshe)

## Poverty of Spirit and Detachment

Eckhart distinguishes between an external, volitional poverty and an inward poverty in which the soul wills nothing, knows nothing, and possesses nothing—not even a place for God to act within it.

> A poor person is one who wills nothing, knows nothing, and has nothing, so that not even a created desire to perform the will of God remains as a separate possession.

## The Distinction Between Gott and Gottheit

In his most radical apophatic turn, Eckhart differentiates the creator God (Gott), who stands in relation to creatures, from the unconditioned Godhead (Gottheit), which abides as an abyssal ground (Abgrund) beyond predication.

> Therefore I pray to God that he may make me free of God, for my essential being is above God insofar as we take God to be the beginning of creatures.

## Breakthrough Beyond Ontic Being

While scholastic metaphysics treats God as the supreme Being (esse), Eckhart's breakthrough (Durchbruch) dissolves the dualism between creator and creature in the groundless ground of the intellect.

> In that breakthrough where I stand free of my own will and of the will of God and of all his works and of God himself, there I am above all creatures and am neither God nor creature.
`,
  },
];

export const SAMPLE_NODES: SampleNodeSpec[] = [
  // Traditions
  {
    id: 'trd:kyoto-school',
    type: 'tradition',
    label: 'Kyoto School',
    canonical_key: 'kyoto-school',
    data: { label: 'Kyoto School', period: '20th century', region: 'Japan', parent_id: null },
  },
  {
    id: 'trd:continental-phenomenology',
    type: 'tradition',
    label: 'Continental Phenomenology',
    canonical_key: 'continental-phenomenology',
    data: { label: 'Continental Phenomenology', period: '20th century', region: 'Germany / Europe', parent_id: null },
  },
  {
    id: 'trd:madhyamaka',
    type: 'tradition',
    label: 'Madhyamaka Buddhism',
    canonical_key: 'madhyamaka-buddhism',
    data: { label: 'Madhyamaka Buddhism', period: '2nd century CE onward', region: 'South & East Asia', parent_id: null },
  },
  {
    id: 'trd:christian-apophatic',
    type: 'tradition',
    label: 'Christian Apophatic Mysticism',
    canonical_key: 'christian-apophatic-mysticism',
    data: { label: 'Christian Apophatic Mysticism', period: '13th–14th century', region: 'Rhineland', parent_id: null },
  },
  // Thinkers
  {
    id: 'thn:nishitani-keiji',
    type: 'thinker',
    label: 'Nishitani Keiji',
    canonical_key: 'nishitani-keiji-1900',
    data: {
      canonical_name: 'Nishitani Keiji',
      aliases: ['Keiji Nishitani', '西谷啓治'],
      dates: '1900–1990',
      tradition_ids: ['trd:kyoto-school'],
    },
  },
  {
    id: 'thn:heidegger-martin',
    type: 'thinker',
    label: 'Martin Heidegger',
    canonical_key: 'heidegger-martin-1889',
    data: {
      canonical_name: 'Martin Heidegger',
      aliases: ['Heidegger'],
      dates: '1889–1976',
      tradition_ids: ['trd:continental-phenomenology'],
    },
  },
  {
    id: 'thn:nagarjuna',
    type: 'thinker',
    label: 'Nāgārjuna',
    canonical_key: 'nagarjuna-0150',
    data: {
      canonical_name: 'Nāgārjuna',
      aliases: ['Nagarjuna', 'नागार्जुन'],
      dates: 'c. 150–250 CE',
      tradition_ids: ['trd:madhyamaka'],
    },
  },
  {
    id: 'thn:meister-eckhart',
    type: 'thinker',
    label: 'Meister Eckhart',
    canonical_key: 'eckhart-von-hochheim-1260',
    data: {
      canonical_name: 'Meister Eckhart',
      aliases: ['Eckhart von Hochheim'],
      dates: 'c. 1260–1328',
      tradition_ids: ['trd:christian-apophatic'],
    },
  },
  // Texts
  {
    id: 'txt:religion-and-nothingness',
    type: 'text',
    label: 'Religion and Nothingness',
    canonical_key: 'religion-and-nothingness-1961',
    data: {
      title: 'Religion and Nothingness',
      author_id: 'thn:nishitani-keiji',
      year: 1961,
      language: 'ja',
      genre: 'philosophical treatise',
    },
  },
  {
    id: 'txt:what-is-metaphysics',
    type: 'text',
    label: 'What Is Metaphysics?',
    canonical_key: 'what-is-metaphysics-1929',
    data: {
      title: 'What Is Metaphysics?',
      author_id: 'thn:heidegger-martin',
      year: 1929,
      language: 'de',
      genre: 'inaugural lecture',
    },
  },
  {
    id: 'txt:mulamadhyamakakarika',
    type: 'text',
    label: 'Mūlamadhyamakakārikā',
    canonical_key: 'mulamadhyamakakarika-0200',
    data: {
      title: 'Mūlamadhyamakakārikā',
      author_id: 'thn:nagarjuna',
      year: 200,
      language: 'sa',
      genre: 'verse treatise',
    },
  },
  {
    id: 'txt:predigt-52',
    type: 'text',
    label: 'Predigt 52 (Beati pauperes spiritu)',
    canonical_key: 'predigt-52-1305',
    data: {
      title: 'Predigt 52 (Beati pauperes spiritu)',
      author_id: 'thn:meister-eckhart',
      year: 1305,
      language: 'gmh',
      genre: 'sermon',
    },
  },
  // Editions
  {
    id: 'edn:van-bragt-1982',
    type: 'edition',
    label: 'Van Bragt tr. (UC Press, 1982)',
    canonical_key: 'van-bragt-1982',
    data: {
      text_id: 'txt:religion-and-nothingness',
      translator: 'Jan Van Bragt',
      publisher: 'University of California Press',
      year: 1982,
      is_original: false,
    },
  },
  {
    id: 'edn:krell-1977',
    type: 'edition',
    label: 'Krell tr. (Basic Writings)',
    canonical_key: 'krell-1977',
    data: {
      text_id: 'txt:what-is-metaphysics',
      translator: 'David Farrell Krell',
      publisher: 'Harper',
      year: 1977,
      is_original: false,
    },
  },
  {
    id: 'edn:garfield-1995',
    type: 'edition',
    label: 'Garfield tr. (Oxford, 1995)',
    canonical_key: 'garfield-1995',
    data: {
      text_id: 'txt:mulamadhyamakakarika',
      translator: 'Jay L. Garfield',
      publisher: 'Oxford University Press',
      year: 1995,
      is_original: false,
    },
  },
  // Concepts
  {
    id: 'cpt:absolute-emptiness',
    type: 'concept',
    label: 'Absolute Emptiness',
    canonical_key: 'absolute-emptiness-kyoto',
    data: {
      label: 'Absolute Emptiness',
      tradition_ids: ['trd:kyoto-school', 'trd:madhyamaka'],
      gloss: 'The open field on which beings appear through non-substantiality rather than a void opposed to being.',
      apophatic_guard: true,
    },
  },
  {
    id: 'cpt:nothingness-phenomenological',
    type: 'concept',
    label: 'The Nothing (Phenomenological)',
    canonical_key: 'the-nothing-phenomenology',
    data: {
      label: 'The Nothing (Phenomenological)',
      tradition_ids: ['trd:continental-phenomenology'],
      gloss: 'That which nihilates in Angst and discloses finite Being in Dasein’s transcendence.',
      apophatic_guard: true,
    },
  },
  {
    id: 'cpt:dependent-origination',
    type: 'concept',
    label: 'Dependent Origination',
    canonical_key: 'dependent-origination-madhyamaka',
    data: {
      label: 'Dependent Origination',
      tradition_ids: ['trd:madhyamaka'],
      gloss: 'Co-arising of phenomena without independent intrinsic essence (svabhāva).',
      apophatic_guard: false,
    },
  },
  {
    id: 'cpt:apophatic-ground',
    type: 'concept',
    label: 'Abyssal Ground (Abgrund)',
    canonical_key: 'apophatic-ground-eckhart',
    data: {
      label: 'Abyssal Ground (Abgrund)',
      tradition_ids: ['trd:christian-apophatic'],
      gloss: 'Unconditioned Godhead prior to the creator–creature relation.',
      apophatic_guard: true,
    },
  },
  // Terms (distinct from Concepts per §II.1.1)
  {
    id: 'trm:sunyata',
    type: 'term',
    label: 'Śūnyatā (空)',
    canonical_key: 'sunyata-sa-ja',
    data: {
      original: 'शून्यता / 空',
      transliteration: 'śūnyatā / kū',
      language: 'sa/ja',
      gloss: 'Emptiness of inherent existence; open field of interpenetration.',
      concept_ids: ['cpt:absolute-emptiness'],
    },
  },
  {
    id: 'trm:das-nichts',
    type: 'term',
    label: 'das Nichts',
    canonical_key: 'das-nichts-de',
    data: {
      original: 'das Nichts',
      transliteration: 'das Nichts',
      language: 'de',
      gloss: 'Heideggerian nothingness disclosed in Angst, prior to logical negation.',
      concept_ids: ['cpt:nothingness-phenomenological'],
    },
  },
  {
    id: 'trm:gottheit',
    type: 'term',
    label: 'Gottheit',
    canonical_key: 'gottheit-gmh',
    data: {
      original: 'Gotheit',
      transliteration: 'Gottheit',
      language: 'gmh',
      gloss: 'Unconditioned Godhead distinct from the creator God (Gott).',
      concept_ids: ['cpt:apophatic-ground'],
    },
  },
  // Positions & Arguments
  {
    id: 'pos:western-nihilism',
    type: 'position',
    label: 'Relative Nihilism',
    canonical_key: 'western-relative-nihilism',
    data: {
      label: 'Relative Nihilism',
      holder_ids: [],
      thesis: 'Treats nothingness as a negative void standing over against being.',
    },
  },
  {
    id: 'pos:onto-theology',
    type: 'position',
    label: 'Classical Onto-Theology',
    canonical_key: 'classical-onto-theology',
    data: {
      label: 'Classical Onto-Theology',
      holder_ids: [],
      thesis: 'Identifies Being with a highest causal entity, obscuring the ontological difference.',
    },
  },
  {
    id: 'arg:svabhava-refutation',
    type: 'argument',
    label: 'Emptiness Enables Causality',
    canonical_key: 'nagarjuna-svabhava-refutation',
    data: {
      conclusion: 'Dependent origination is impossible if phenomena possess inherent essence (svabhāva).',
      premise_ids: ['cpt:dependent-origination'],
      form: 'transcendental',
      target_id: 'pos:western-nihilism',
    },
  },
  // Distinctions (each bound by exact cardinality-2 CONTRASTS edges per Invariant 9)
  {
    id: 'dst:two-truths',
    type: 'distinction',
    label: 'Conventional vs. Ultimate Truth',
    canonical_key: 'nagarjuna-two-truths',
    data: {
      pole_a_id: 'cpt:dependent-origination',
      pole_b_id: 'cpt:absolute-emptiness',
      a: 'saṃvṛti-satya (conventional truth)',
      b: 'paramārtha-satya (ultimate truth)',
      author_id: 'thn:nagarjuna',
      statement: 'Ultimate emptiness cannot be taught without relying on conventional linguistic practice.',
      constraint_active: true,
    },
  },
  {
    id: 'dst:gott-vs-gottheit',
    type: 'distinction',
    label: 'Gott vs. Gottheit',
    canonical_key: 'eckhart-gott-gottheit',
    data: {
      pole_a_id: 'pos:onto-theology',
      pole_b_id: 'cpt:apophatic-ground',
      a: 'Gott (creator God)',
      b: 'Gottheit (unconditioned Godhead)',
      author_id: 'thn:meister-eckhart',
      statement: 'Distinguishes relational creator God from the abyssal Godhead beyond creaturely predication.',
      constraint_active: true,
    },
  },
  // Aporia (the structural broker node connecting traditions!)
  {
    id: 'apo:nihilism-and-groundlessness',
    type: 'aporia',
    label: 'Can Groundlessness Escape Nihilism?',
    canonical_key: 'aporia-groundlessness-nihilism',
    data: {
      question: 'How does non-substantial groundlessness avoid collapsing into sheer privative nihilism?',
      why_unresolvable: 'Every attempt to ground non-substantiality as an ontic foundation reinstates the substantialism it negates.',
      functional_value: 'Keeps inquiry open between Kyoto School, Madhyamaka, and phenomenological disclosure without flattening.',
      tradition_ids: ['trd:kyoto-school', 'trd:continental-phenomenology', 'trd:madhyamaka'],
      status: 'open',
    },
  },
  // Paradox (Schema 2.0.0 — resolution_blocked: true + >= 2 HAS_POLE edges per Invariant 8!)
  {
    id: 'prx:non-substantial-ground',
    type: 'paradox',
    label: 'Emptiness Enables Concrete Being',
    canonical_key: 'paradox-emptiness-concrete-being',
    data: {
      label: 'Emptiness Enables Concrete Being',
      tension_axis: 'ontological',
      collapse_mode: 'Collapses either into privative nihilism (nothing exists) or substantialist onto-theology (fixed svabhāva).',
      why_unresolvable: 'The two poles cannot be collapsed into a single univocal predicate without erasing dependent co-arising.',
      apophatic_guard: true,
      resolution_blocked: true,
    },
  },
  // Decision (Schema 2.0.0 — durable audit record of curator adjudication preserved across rebuilds)
  {
    id: 'dec:alias-dogen-nishitani-init',
    type: 'decision',
    label: 'Curator Alias Policy: Multi-Script Thinker Names',
    canonical_key: 'decision-initial-multiscript-aliases',
    data: {
      decision_type: 'alias_merge',
      actor: 'curator',
      rationale: 'Canonicalized Nishitani (西谷啓治) and Nāgārjuna (नागार्जुन) surface forms into Tier 2 alias table without altering vault files.',
      subject_ids: ['thn:nishitani-keiji', 'thn:nagarjuna'],
      outcome: 'approved',
    },
  },
  // Provisional node (demonstrates Tier 3 adjudication queue & statistical exclusion!)
  {
    id: 'cpt:provisional-void-candidate',
    type: 'concept',
    label: 'Absolute Void (Provisional)',
    canonical_key: 'provisional-absolute-void',
    data: {
      label: 'Absolute Void (Provisional)',
      tradition_ids: ['trd:kyoto-school'],
      gloss: 'Candidate extracted label pending curator adjudication against Absolute Emptiness.',
      apophatic_guard: true,
    },
    provisional: true,
  },
];

export const SAMPLE_EDGES: SampleEdgeSpec[] = [
  // Translations
  {
    type: 'TRANSLATED_BY',
    from: 'txt:religion-and-nothingness',
    to: 'edn:van-bragt-1982',
    status: 'textual',
    sourceFilename: 'nishitani-1982-religion-and-nothingness.md',
    verbatimSpans: ['# Religion and Nothingness — Nishitani Keiji (1982, tr. Jan Van Bragt)'],
    warrant: null,
    scope_note: null,
    contest_note: null,
    confidence: 0.99,
    translated: true,
    translator: 'Jan Van Bragt',
  },
  {
    type: 'TRANSLATED_BY',
    from: 'txt:what-is-metaphysics',
    to: 'edn:krell-1977',
    status: 'textual',
    sourceFilename: 'heidegger-1929-what-is-metaphysics.md',
    verbatimSpans: ['# What Is Metaphysics? — Martin Heidegger (1929, tr. David Farrell Krell)'],
    warrant: null,
    scope_note: null,
    contest_note: null,
    confidence: 0.99,
    translated: true,
    translator: 'David Farrell Krell',
  },
  {
    type: 'TRANSLATED_BY',
    from: 'txt:mulamadhyamakakarika',
    to: 'edn:garfield-1995',
    status: 'textual',
    sourceFilename: 'nagarjuna-mulamadhyamakakarika-ch24.md',
    verbatimSpans: ['# Mūlamadhyamakakārikā (Chapter 24) — Nāgārjuna (tr. Jay L. Garfield)'],
    warrant: null,
    scope_note: null,
    contest_note: null,
    confidence: 0.99,
    translated: true,
    translator: 'Jay L. Garfield',
  },
  // Nishitani textual relations
  {
    type: 'CRITIQUES',
    from: 'thn:nishitani-keiji',
    to: 'pos:western-nihilism',
    status: 'textual',
    sourceFilename: 'nishitani-1982-religion-and-nothingness.md',
    verbatimSpans: [
      'Nihilism, for Nietzsche, is not a conclusion but a horizon that withdraws as it is approached, and this withdrawal is itself the sign of a question left unasked.',
    ],
    warrant: null,
    scope_note: null,
    contest_note: null,
    confidence: 0.93,
    translated: true,
    translator: 'Jan Van Bragt',
  },
  {
    type: 'DEFINES',
    from: 'txt:religion-and-nothingness',
    to: 'trm:sunyata',
    status: 'textual',
    sourceFilename: 'nishitani-1982-religion-and-nothingness.md',
    verbatimSpans: [
      'Emptiness is not a vacuum standing over against being, nor a dark void swallowing things, but the open field on which each being comes into its own self-nature precisely through its non-substantiality.',
    ],
    warrant: null,
    scope_note: null,
    contest_note: null,
    confidence: 0.95,
    translated: true,
    translator: 'Jan Van Bragt',
  },
  {
    type: 'DEVELOPS',
    from: 'thn:nishitani-keiji',
    to: 'cpt:absolute-emptiness',
    status: 'textual',
    sourceFilename: 'nishitani-1982-religion-and-nothingness.md',
    verbatimSpans: [
      'Nishitani draws a sharp distinction between relative nothingness (nihility) and absolute nothingness (śūnyatā): whereas nihility still reifies nothingness as a negation of being, śūnyatā empties emptiness itself so that form and emptiness interpenetrate without duality.',
    ],
    warrant: null,
    scope_note: null,
    contest_note: null,
    confidence: 0.94,
    translated: true,
    translator: 'Jan Van Bragt',
  },
  {
    type: 'CRITIQUES',
    from: 'thn:nishitani-keiji',
    to: 'cpt:nothingness-phenomenological',
    status: 'disputed',
    sourceFilename: 'nishitani-1982-religion-and-nothingness.md',
    verbatimSpans: [
      'Wherever nothingness is still conceived as the reverse side of being, the subject has not yet broken through to the standpoint where emptiness is identical with the concrete suchness of things.',
    ],
    warrant: 'Nishitani reads Heidegger’s das Nichts as still tethered to Being; Heideggerian commentators contest this reading by citing the finitude of Being itself.',
    scope_note: null,
    contest_note: 'Disputed across traditions: Nishitani argues das Nichts remains a foil to Being, whereas Heidegger’s 1929 text explicitly denies that the nothing is merely logical negation.',
    confidence: 0.87,
    translated: true,
    translator: 'Jan Van Bragt',
  },
  // Heidegger textual relations
  {
    type: 'DEFINES',
    from: 'txt:what-is-metaphysics',
    to: 'trm:das-nichts',
    status: 'textual',
    sourceFilename: 'heidegger-1929-what-is-metaphysics.md',
    verbatimSpans: [
      'The nothing itself nihilates; it is neither an object nor any being at all, and it is not merely the negation of the totality of beings achieved by the intellect.',
    ],
    warrant: null,
    scope_note: null,
    contest_note: null,
    confidence: 0.96,
    translated: true,
    translator: 'David Farrell Krell',
  },
  {
    type: 'CRITIQUES',
    from: 'thn:heidegger-martin',
    to: 'pos:onto-theology',
    status: 'textual',
    sourceFilename: 'heidegger-1929-what-is-metaphysics.md',
    verbatimSpans: [
      'Heidegger critiques classical onto-theology for equating Being with a highest causal entity, thereby forgetting the ontological difference between Being (Sein) and beings (Seiendes).',
    ],
    warrant: null,
    scope_note: null,
    contest_note: null,
    confidence: 0.92,
    translated: true,
    translator: 'David Farrell Krell',
  },
  {
    type: 'DEVELOPS',
    from: 'thn:heidegger-martin',
    to: 'cpt:nothingness-phenomenological',
    status: 'textual',
    sourceFilename: 'heidegger-1929-what-is-metaphysics.md',
    verbatimSpans: [
      'Being and the nothing do belong together, not because both agree in their indeterminateness and immediacy, but rather because Being itself is essentially finite and reveals itself only in the transcendence of Dasein held out into the nothing.',
    ],
    warrant: null,
    scope_note: null,
    contest_note: null,
    confidence: 0.94,
    translated: true,
    translator: 'David Farrell Krell',
  },
  // Nagarjuna textual relations
  {
    type: 'INVERTS',
    from: 'arg:svabhava-refutation',
    to: 'pos:western-nihilism',
    status: 'textual',
    sourceFilename: 'nagarjuna-mulamadhyamakakarika-ch24.md',
    verbatimSpans: [
      'Whatever is dependently co-arisen, that is explained to be emptiness; that, being a dependent designation, is itself the middle way.',
    ],
    warrant: null,
    scope_note: null,
    contest_note: null,
    confidence: 0.95,
    translated: true,
    translator: 'Jay L. Garfield',
  },
  {
    type: 'SUPPORTS',
    from: 'arg:svabhava-refutation',
    to: 'cpt:dependent-origination',
    status: 'textual',
    sourceFilename: 'nagarjuna-mulamadhyamakakarika-ch24.md',
    verbatimSpans: [
      'Nāgārjuna inverts the objection: far from destroying causality and ethical intelligibility, emptiness is the sole condition under which dependent origination (pratītyasamutpāda) functions.',
    ],
    warrant: null,
    scope_note: null,
    contest_note: null,
    confidence: 0.93,
    translated: true,
    translator: 'Jay L. Garfield',
  },
  {
    type: 'DEVELOPS',
    from: 'thn:nagarjuna',
    to: 'dst:two-truths',
    status: 'textual',
    sourceFilename: 'nagarjuna-mulamadhyamakakarika-ch24.md',
    verbatimSpans: [
      'Without a foundation in the conventional truth, the significance of the ultimate cannot be taught; without understanding the significance of the ultimate, liberation is not achieved.',
    ],
    warrant: null,
    scope_note: null,
    contest_note: null,
    confidence: 0.96,
    translated: true,
    translator: 'Jay L. Garfield',
  },
  // Eckhart textual relations
  {
    type: 'DEFINES',
    from: 'txt:predigt-52',
    to: 'trm:gottheit',
    status: 'textual',
    sourceFilename: 'eckhart-german-sermons-predigt-52.md',
    verbatimSpans: [
      'Therefore I pray to God that he may make me free of God, for my essential being is above God insofar as we take God to be the beginning of creatures.',
    ],
    warrant: null,
    scope_note: null,
    contest_note: null,
    confidence: 0.94,
    translated: true,
    translator: 'Maurice O’C. Walshe',
  },
  {
    type: 'DEVELOPS',
    from: 'thn:meister-eckhart',
    to: 'dst:gott-vs-gottheit',
    status: 'textual',
    sourceFilename: 'eckhart-german-sermons-predigt-52.md',
    verbatimSpans: [
      'In that breakthrough where I stand free of my own will and of the will of God and of all his works and of God himself, there I am above all creatures and am neither God nor creature.',
    ],
    warrant: null,
    scope_note: null,
    contest_note: null,
    confidence: 0.91,
    translated: true,
    translator: 'Maurice O’C. Walshe',
  },
  // Inferential historical influence (acyclic!)
  {
    type: 'INFLUENCED_BY',
    from: 'thn:nishitani-keiji',
    to: 'thn:heidegger-martin',
    status: 'inferential',
    sourceFilename: 'nishitani-1982-religion-and-nothingness.md',
    verbatimSpans: [
      "Addressing Martin Heidegger's phenomenology of Angst and das Nichts, Nishitani observes that Heidegger's account of nothingness discloses the groundlessness of Dasein, yet remains tethered to the horizon of Being as its correlative foil.",
    ],
    warrant: 'Nishitani studied with Heidegger in Freiburg (1937–1939) and explicitly engages Heidegger’s Angst/das Nichts analysis in Chapter 4.',
    scope_note: null,
    contest_note: null,
    confidence: 0.91,
    translated: true,
    translator: 'Jan Van Bragt',
  },
  {
    type: 'INFLUENCED_BY',
    from: 'thn:nishitani-keiji',
    to: 'thn:nagarjuna',
    status: 'inferential',
    sourceFilename: 'nishitani-1982-religion-and-nothingness.md',
    verbatimSpans: [
      'Moving beyond relative nihility requires turning from the field of consciousness to the field of absolute emptiness (śūnyatā / kū).',
    ],
    warrant: 'Nishitani’s standpoint of śūnyatā directly inherits the Mahāyāna / Madhyamaka non-dual emptying of emptiness.',
    scope_note: null,
    contest_note: null,
    confidence: 0.89,
    translated: true,
    translator: 'Jan Van Bragt',
  },
  // Comparative editorial relations (strictly editorial + mandatory scope_note for RESONATES_WITH!)
  {
    type: 'RECASTS',
    from: 'thn:nishitani-keiji',
    to: 'apo:nihilism-and-groundlessness',
    status: 'editorial',
    sourceFilename: 'nishitani-1982-religion-and-nothingness.md',
    verbatimSpans: [
      'Moving beyond relative nihility requires turning from the field of consciousness to the field of absolute emptiness (śūnyatā / kū).',
    ],
    warrant: 'Curatorial reading: Nishitani reframes modern European nihilism as a threshold toward Madhyamaka śūnyatā.',
    scope_note: null,
    contest_note: null,
    confidence: 0.84,
    translated: true,
    translator: 'Jan Van Bragt',
  },
  {
    type: 'RECASTS',
    from: 'thn:heidegger-martin',
    to: 'apo:nihilism-and-groundlessness',
    status: 'editorial',
    sourceFilename: 'heidegger-1929-what-is-metaphysics.md',
    verbatimSpans: [
      'Anxiety reveals the nothing because in it beings as a whole slip away from us, leaving only pure Da-sein held out into the nothing without any ground to grasp.',
    ],
    warrant: 'Curatorial reading: Heidegger recasts groundlessness as the phenomenological condition for disclosing finite Being.',
    scope_note: null,
    contest_note: null,
    confidence: 0.82,
    translated: true,
    translator: 'David Farrell Krell',
  },
  {
    type: 'RECASTS',
    from: 'thn:nagarjuna',
    to: 'apo:nihilism-and-groundlessness',
    status: 'editorial',
    sourceFilename: 'nagarjuna-mulamadhyamakakarika-ch24.md',
    verbatimSpans: [
      'Whatever is dependently co-arisen, that is explained to be emptiness; that, being a dependent designation, is itself the middle way.',
    ],
    warrant: 'Curatorial reading: Nāgārjuna dissolves the nihilism aporia by identifying emptiness with dependent origination.',
    scope_note: null,
    contest_note: null,
    confidence: 0.85,
    translated: true,
    translator: 'Jay L. Garfield',
  },
  {
    type: 'RESONATES_WITH',
    from: 'cpt:absolute-emptiness',
    to: 'cpt:apophatic-ground',
    status: 'editorial',
    sourceFilename: 'eckhart-german-sermons-predigt-52.md',
    verbatimSpans: [
      'Therefore I pray to God that he may make me free of God, for my essential being is above God insofar as we take God to be the beginning of creatures.',
    ],
    warrant: 'Editorial comparison: both Nishitani’s śūnyatā and Eckhart’s Gottheit negate an objectified supreme being in favor of a non-dual ground.',
    scope_note:
      'To exceed structural resemblance and claim doctrinal identity, one would have to show that Eckhart’s Trinitarian intellectus abandons substantialist ontology in the same sense as Madhyamaka pratītyasamutpāda.',
    contest_note: null,
    confidence: 0.76,
    translated: true,
    translator: 'Maurice O’C. Walshe',
  },
  {
    type: 'INCOMMENSURABLE_WITH',
    from: 'cpt:nothingness-phenomenological',
    to: 'cpt:dependent-origination',
    status: 'editorial',
    sourceFilename: 'heidegger-1929-what-is-metaphysics.md',
    verbatimSpans: [
      'Being and the nothing do belong together, not because both agree in their indeterminateness and immediacy, but rather because Being itself is essentially finite and reveals itself only in the transcendence of Dasein held out into the nothing.',
    ],
    warrant: 'Both vocabularies reject substantialist metaphysics, yet Heidegger anchors disclosure in Dasein’s existential transcendence whereas Madhyamaka dissolves self-nature across all co-arising dharmas without privileging human Dasein.',
    scope_note: null,
    contest_note: null,
    confidence: 0.78,
    translated: true,
    translator: 'David Farrell Krell',
  },
  // Schema 2.0.0: EDITION_OF (concrete edition -> abstract work)
  {
    type: 'EDITION_OF',
    from: 'edn:van-bragt-1982',
    to: 'txt:religion-and-nothingness',
    status: 'textual',
    sourceFilename: 'nishitani-1982-religion-and-nothingness.md',
    verbatimSpans: ['# Religion and Nothingness — Nishitani Keiji (1982, tr. Jan Van Bragt)'],
    warrant: null,
    scope_note: null,
    contest_note: null,
    confidence: 0.99,
    translated: true,
    translator: 'Jan Van Bragt',
  },
  {
    type: 'EDITION_OF',
    from: 'edn:krell-1977',
    to: 'txt:what-is-metaphysics',
    status: 'textual',
    sourceFilename: 'heidegger-1929-what-is-metaphysics.md',
    verbatimSpans: ['# What Is Metaphysics? — Martin Heidegger (1929, tr. David Farrell Krell)'],
    warrant: null,
    scope_note: null,
    contest_note: null,
    confidence: 0.99,
    translated: true,
    translator: 'David Farrell Krell',
  },
  {
    type: 'EDITION_OF',
    from: 'edn:garfield-1995',
    to: 'txt:mulamadhyamakakarika',
    status: 'textual',
    sourceFilename: 'nagarjuna-mulamadhyamakakarika-ch24.md',
    verbatimSpans: ['# Mūlamadhyamakakārikā (Chapter 24) — Nāgārjuna (tr. Jay L. Garfield)'],
    warrant: null,
    scope_note: null,
    contest_note: null,
    confidence: 0.99,
    translated: true,
    translator: 'Jay L. Garfield',
  },
  // Schema 2.0.0: HAS_POLE (Paradox -> >= 2 evidenced contradictory poles per Invariant 8)
  {
    type: 'HAS_POLE',
    from: 'prx:non-substantial-ground',
    to: 'pos:western-nihilism',
    status: 'textual',
    sourceFilename: 'nagarjuna-mulamadhyamakakarika-ch24.md',
    verbatimSpans: [
      'If all of this is empty, neither arising nor ceasing exists, and from this it would follow that the Four Noble Truths do not exist.',
    ],
    warrant: null,
    scope_note: null,
    contest_note: null,
    confidence: 0.94,
    translated: true,
    translator: 'Jay L. Garfield',
  },
  {
    type: 'HAS_POLE',
    from: 'prx:non-substantial-ground',
    to: 'arg:svabhava-refutation',
    status: 'textual',
    sourceFilename: 'nishitani-1982-religion-and-nothingness.md',
    verbatimSpans: [
      'Emptiness is not a vacuum standing over against being, nor a dark void swallowing things, but the open field on which each being comes into its own self-nature precisely through its non-substantiality.',
    ],
    warrant: null,
    scope_note: null,
    contest_note: null,
    confidence: 0.95,
    translated: true,
    translator: 'Jan Van Bragt',
  },
  // Schema 2.0.0: CONTRASTS (exact cardinality 2 per active Distinction per Invariant 9)
  {
    type: 'CONTRASTS',
    from: 'dst:two-truths',
    to: 'cpt:dependent-origination',
    status: 'textual',
    sourceFilename: 'nagarjuna-mulamadhyamakakarika-ch24.md',
    verbatimSpans: [
      'Without a foundation in the conventional truth, the significance of the ultimate cannot be taught; without understanding the significance of the ultimate, liberation is not achieved.',
    ],
    warrant: null,
    scope_note: null,
    contest_note: null,
    confidence: 0.96,
    translated: true,
    translator: 'Jay L. Garfield',
  },
  {
    type: 'CONTRASTS',
    from: 'dst:two-truths',
    to: 'cpt:absolute-emptiness',
    status: 'textual',
    sourceFilename: 'nagarjuna-mulamadhyamakakarika-ch24.md',
    verbatimSpans: [
      'Nāgārjuna articulates the distinction between conventional truth (saṃvṛti-satya) and ultimate truth (paramārtha-satya), insisting that ultimate emptiness cannot be taught apart from conventional linguistic practice.',
    ],
    warrant: null,
    scope_note: null,
    contest_note: null,
    confidence: 0.96,
    translated: true,
    translator: 'Jay L. Garfield',
  },
  {
    type: 'CONTRASTS',
    from: 'dst:gott-vs-gottheit',
    to: 'pos:onto-theology',
    status: 'textual',
    sourceFilename: 'eckhart-german-sermons-predigt-52.md',
    verbatimSpans: [
      'In his most radical apophatic turn, Eckhart differentiates the creator God (Gott), who stands in relation to creatures, from the unconditioned Godhead (Gottheit), which abides as an abyssal ground (Abgrund) beyond predication.',
    ],
    warrant: null,
    scope_note: null,
    contest_note: null,
    confidence: 0.94,
    translated: true,
    translator: 'Maurice O’C. Walshe',
  },
  {
    type: 'CONTRASTS',
    from: 'dst:gott-vs-gottheit',
    to: 'cpt:apophatic-ground',
    status: 'textual',
    sourceFilename: 'eckhart-german-sermons-predigt-52.md',
    verbatimSpans: [
      'Therefore I pray to God that he may make me free of God, for my essential being is above God insofar as we take God to be the beginning of creatures.',
    ],
    warrant: null,
    scope_note: null,
    contest_note: null,
    confidence: 0.95,
    translated: true,
    translator: 'Maurice O’C. Walshe',
  },
  // Provisional node connection (excluded from stats until adjudicated)
  {
    type: 'RESONATES_WITH',
    from: 'cpt:provisional-void-candidate',
    to: 'cpt:absolute-emptiness',
    status: 'editorial',
    sourceFilename: 'nishitani-1982-religion-and-nothingness.md',
    verbatimSpans: [
      'Emptiness is not a vacuum standing over against being, nor a dark void swallowing things, but the open field on which each being comes into its own self-nature precisely through its non-substantiality.',
    ],
    warrant: 'Auto-queued provisional candidate awaiting curator adjudication.',
    scope_note: 'Pending adjudication: verify whether "Absolute Void" is merely an alias for Absolute Emptiness or an opposing privative concept.',
    contest_note: null,
    confidence: 0.68,
    translated: true,
    translator: 'Jan Van Bragt',
  },
];
