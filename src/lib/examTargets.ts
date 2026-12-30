export interface ExamTargetGroup {
  exam: string;
  subExams: string[];
}

export const EXAM_TARGET_GROUPS: ExamTargetGroup[] = [
  {
    exam: 'SSC',
    subExams: [
      'SSC CGL',
      'SSC CHSL',
      'SSC MTS',
      'SSC GD Constable',
      'SSC CPO',
      'SSC JE',
      'SSC Stenographer',
    ],
  },
  {
    exam: 'Railway (RRB)',
    subExams: [
      'RRB NTPC',
      'RRB Group D',
      'RRB ALP',
      'RRB Technician',
      'RRB JE',
      'RPF Constable',
      'RPF SI',
    ],
  },
  {
    exam: 'Bihar Exams',
    subExams: [
      'BPSC CCE',
      'Bihar Police Constable',
      'Bihar Police SI (Daroga)',
      'BSSC Inter Level',
      'BSSC CGL',
      'Bihar Civil Court',
      'Bihar STET / TRE',
    ],
  },
  {
    exam: 'Banking',
    subExams: [
      'IBPS PO',
      'IBPS Clerk',
      'IBPS RRB PO / Clerk',
      'SBI PO',
      'SBI Clerk',
      'RBI Assistant',
    ],
  },
  {
    exam: 'Police & Defence',
    subExams: [
      'UP Police Constable / SI',
      'Delhi Police',
      'Army Agniveer',
      'NDA',
      'CDS',
      'CISF / CRPF / BSF',
    ],
  },
  {
    exam: 'Teaching',
    subExams: [
      'CTET',
      'UPTET',
      'BTET',
      'KVS / NVS',
    ],
  },
  {
    exam: 'UPSC & State PSC',
    subExams: [
      'UPSC CSE (IAS / IPS)',
      'UPPSC',
      'JPSC',
      'MPPSC',
    ],
  },
  {
    exam: 'Computer & Skill',
    subExams: [
      'CCC',
      'DCA / ADCA',
      'DEO / Typing Test',
    ],
  },
];

export function formatTargetExam(exam: string, subExam: string): string {
  const e = exam.trim();
  const s = subExam.trim();
  if (!e) return s;
  if (!s) return e;
  return `${e} - ${s}`;
}

export function parseTargetExam(value?: string | null): {
  exam: string;
  subExam: string;
  custom: string;
} {
  const raw = String(value || '').trim();
  if (!raw) return { exam: '', subExam: '', custom: '' };

  for (const group of EXAM_TARGET_GROUPS) {
    if (raw === group.exam) {
      return { exam: group.exam, subExam: '', custom: '' };
    }
    const prefix = `${group.exam} - `;
    if (raw.startsWith(prefix)) {
      const rest = raw.slice(prefix.length).trim();
      if (group.subExams.includes(rest)) {
        return { exam: group.exam, subExam: rest, custom: '' };
      }
      return { exam: group.exam, subExam: '__other__', custom: rest };
    }
    if (group.subExams.includes(raw)) {
      return { exam: group.exam, subExam: raw, custom: '' };
    }
  }

  return { exam: '__other__', subExam: '', custom: raw };
}
