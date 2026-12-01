// プロップ（Funded7 など）の口座の目安: 失格まで・今日あといくら・目標まで・無取引の期限。
// もとは T580 の MT5 の EA（R_ExportHistoryMT5）が書く口座の残高・有効証拠金。正しい値は会社の画面。

export interface PropRules {
  /** 初期資金（円）。全体の損失と目標はここから数える */
  initial: number;
  /** 1 日の最大損失（%。前日の終わりの残高から） */
  daily: number;
  /** 全体の最大損失（%。初期資金に固定） */
  total: number;
  /** 利益目標（%。0 なら目標なし = プロ口座） */
  target: number;
  /** 無取引で失効する日数 */
  idleDays: number;
  /** 購入した日（UTC ミリ秒）。まだ取引が無いときは、ここから数える */
  since: number;
}

export interface Mt5Account {
  login: string;
  company: string;
  server: string;
  currency: string;
  leverage: number;
  deposit: number;
  balance: number;
  equity: number;
  /** 全部のポジションが S/L で終わったときの残高。S/L の無いポジションがあれば null */
  stopEquity: number | null;
  /** 今日（サーバー時刻）の初めの残高 */
  dayStart: number;
  /** 書いた時刻（サーバー時刻と GMT） */
  serverTime: number;
  gmt: number;
}

const time = (s: string) => {
  const m = /(\d{4})\.(\d{2})\.(\d{2}) (\d{2}):(\d{2}):(\d{2})/.exec(s);
  return m ? Date.UTC(+m[1], +m[2] - 1, +m[3], +m[4], +m[5], +m[6]) : NaN;
};

/** EA が書いたファイルの #account の行。無ければ・壊れていれば null（書きかけのファイルは使わない） */
export function parseMt5Account(text: string): Mt5Account | null {
  const line = text.split(/\r?\n/).find((l) => l.startsWith('#account,'));
  const c = line?.split(',');
  if (!c || c.length !== 13) return null;
  const a: Mt5Account = {
    login: c[1],
    company: c[2],
    server: c[3],
    currency: c[4],
    leverage: Number(c[5]),
    deposit: Number(c[6]),
    balance: Number(c[7]),
    equity: Number(c[8]),
    stopEquity: c[9] === '-1' ? null : Number(c[9]),
    dayStart: Number(c[10]),
    serverTime: time(c[11]),
    gmt: time(c[12]),
  };
  const nums = [a.balance, a.equity, a.dayStart, a.serverTime, a.gmt, a.stopEquity ?? 0];
  return /^\d+$/.test(a.login) && nums.every(Number.isFinite) ? a : null;
}

const DAY = 86_400_000;

export interface PropStatus {
  /** 全体の失格ラインまで（円） */
  totalRoom: number;
  /** 今日あといくら負けられるか（円。1 日の損失と全体のうち、近い方） */
  todayRoom: number;
  /** 今日の残りを決めているのが全体の方か */
  byTotal: boolean;
  /** 全部のポジションが S/L で終わったあとに残る「今日あと」。S/L の無いポジションがあれば null */
  afterStops: number | null;
  /** 目標まで（円。届いていれば 0 以下。目標なしなら null） */
  toTarget: number | null;
  /** 最後の取引（建てた・決済した）の時刻。無ければ null */
  lastTrade: number | null;
  /** 最後の取引（無ければ購入日）から何日 */
  idle: number;
  /** 失効する時刻 */
  expires: number;
}

/**
 * @param lastTrade 最後に建てた・決済した時刻（UTC）
 * @param now 今（UTC）
 * @param sameDay 届いた口座が今日（サーバー時刻）のものか。前の日のものなら、今の残高を今日の初めの残高とみなす
 */
export function propStatus(r: PropRules, a: Pick<Mt5Account, 'balance' | 'equity' | 'stopEquity' | 'dayStart'>, lastTrade: number | null, now: number, sameDay = true): PropStatus {
  const floor = r.initial * (1 - r.total / 100);
  const day = sameDay ? a.dayStart : a.balance;
  const dayFloor = day * (1 - r.daily / 100);
  const line = Math.max(floor, dayFloor);
  const from = lastTrade ?? r.since;
  return {
    totalRoom: a.equity - floor,
    todayRoom: a.equity - line,
    byTotal: floor >= dayFloor,
    afterStops: a.stopEquity === null ? null : a.stopEquity - line,
    toTarget: r.target > 0 ? r.initial * (1 + r.target / 100) - a.balance : null,
    lastTrade,
    idle: Math.max(0, Math.floor((now - from) / DAY)),
    expires: from + r.idleDays * DAY,
  };
}

/** 合格に要る取引日数・取引回数（2 フェーズ。各フェーズ・プロ口座ごと） */
export const MIN_DAYS = 3;
export const MIN_TRADES = 10;

/** 数えるのに要る取引の値（Mt4Trade の一部。時刻はサーバー時刻） */
export interface PropTrade {
  openServer: number;
  closeServer: number | null;
  profit: number;
  swap: number;
  commission: number;
}

export interface PropCounts {
  /** 取引日数: 建てたか決済した日（サーバー時刻）の数 */
  days: number;
  /** 取引回数: 決済した取引の数 */
  trades: number;
  /** 15 秒・30 秒より短く決済した取引の数 */
  under15: number;
  under30: number;
  /** 利益の偏り: （2 番目 + 3 番目）÷ 1 番目。勝ちが 3 回に満たなければ null */
  qc: number | null;
}

export function propCounts(trades: readonly PropTrade[]): PropCounts {
  const days = new Set<number>();
  for (const t of trades) {
    days.add(Math.floor(t.openServer / DAY));
    if (t.closeServer !== null) days.add(Math.floor(t.closeServer / DAY));
  }
  const closed = trades.filter((t) => t.closeServer !== null);
  const held = closed.map((t) => (t.closeServer! - t.openServer) / 1000);
  const wins = closed
    .map((t) => t.profit + t.swap + t.commission)
    .filter((v) => v > 0)
    .sort((a, b) => b - a);
  return {
    days: days.size,
    trades: closed.length,
    under15: held.filter((s) => s < 15).length,
    under30: held.filter((s) => s < 30).length,
    qc: wins.length >= 3 ? (wins[1] + wins[2]) / wins[0] : null,
  };
}
