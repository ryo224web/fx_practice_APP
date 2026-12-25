//+------------------------------------------------------------------+
//| R_ExportHistoryMT5.mq5  (Expert Advisor)                          |
//| Writes the history (closed trades), open positions and the        |
//| account (balance, equity) of the logged-in MT5 account to a CSV   |
//| for FX Practice. It never trades and never sends prices or bars.  |
//|                                                                    |
//| Output: MQL5\Files\fxp\fx_practice_mt5_<login>.csv (one file per  |
//| account, so accounts never mix). Same columns as R_ExportHistory  |
//| (MT4) plus the closing deal's ticket (the number Notion shows);    |
//| the second line starts with #account.                             |
//| Written when a trade opens / closes / its S/L or T/P moves, every |
//| minute while positions are open, and every 10 minutes otherwise.  |
//|                                                                    |
//| Kept as UTF-8 in git; npm run deploy-mt4 copies it to the MT5     |
//| data folder as UTF-16. Japanese instructions: CLAUDE.md ("MT5").  |
//+------------------------------------------------------------------+
#property version     "1.02"
#property copyright   "R（FX Practice 用の自作ツール）"
#property description "FX Practice 用に、ログイン中の口座の取引履歴と残高を書き出す EA です。注文は一切出しません。"
#property description "MQL5\\Files\\fxp\\fx_practice_mt5_口座番号.csv に書きます（口座ごとに別のファイル。時刻はサーバー時刻）。"
#property description "価格や 1 分足は書きません（FX Practice のチャートは TitanFX のまま）。"

input int OpenSec = 60;   // Seconds between writes while positions are open
input int IdleSec = 600;  // Seconds between writes otherwise
input string Folder = "fxp"; // Output folder (in MQL5\Files; linked to Dropbox)

string   g_last = "";
datetime g_written = 0;
int      g_wait = 0;

string Clean(string s)
{
   StringReplace(s, ",", " ");
   StringReplace(s, "\r", " ");
   StringReplace(s, "\n", " ");
   return s;
}

string Time(datetime t) { return t > 0 ? TimeToString(t, TIME_DATE | TIME_SECONDS) : ""; }
string Num(double v, int digits) { return DoubleToString(v, digits); }

// Prices are written with 8 digits at most, so the digits of a symbol not in Market Watch do not matter
string Price(double p)
{
   if(p <= 0) return "0";
   string s = DoubleToString(p, 8);
   int n = StringLen(s);
   while(n > 1 && StringGetCharacter(s, n - 1) == '0') n--;
   if(StringGetCharacter(s, n - 1) == '.') n--;
   return StringSubstr(s, 0, n);
}

string Row(string ticket, datetime openTime, bool buy, double lots, string symbol, double openPrice, double sl, double tp,
           datetime closeTime, double closePrice, double commission, double swap, double profit, string comment, ulong deal)
{
   return ticket + "," + Time(openTime) + "," + (buy ? "buy" : "sell") + "," + Num(lots, 2) + "," + symbol + "," +
          Price(openPrice) + "," + Price(sl) + "," + Price(tp) + "," + Time(closeTime) + "," +
          (closeTime > 0 ? Price(closePrice) : "") + "," + Num(commission, 2) + "," + Num(swap, 2) + "," + Num(profit, 2) + "," + Clean(comment) + "," + (deal > 0 ? IntegerToString((long)deal) : "") + "\r\n";
}

// What was sent last time, without the moving equity (a change of this is written at once)
string Signature()
{
   string s = IntegerToString(AccountInfoInteger(ACCOUNT_LOGIN)) + "|" + Num(AccountInfoDouble(ACCOUNT_BALANCE), 2);
   for(int i = 0; i < PositionsTotal(); i++)
   {
      ulong t = PositionGetTicket(i);
      if(t == 0) continue;
      s += "|" + IntegerToString((long)t) + ":" + Num(PositionGetDouble(POSITION_VOLUME), 2) + ":" + Price(PositionGetDouble(POSITION_SL)) + ":" + Price(PositionGetDouble(POSITION_TP));
   }
   return s;
}

// Commission and fee of the opening deals of a position, for this part of its volume
void EntryOf(const ulong &deals[], long position, datetime &openTime, double &openPrice, bool &buy, double &sl, double &tp, double &volume, double &cost, string &comment)
{
   openTime = 0; openPrice = 0; buy = true; sl = 0; tp = 0; volume = 0; cost = 0; comment = "";
   double sum = 0;
   for(int i = 0; i < ArraySize(deals); i++)
   {
      ulong d = deals[i];
      if(HistoryDealGetInteger(d, DEAL_POSITION_ID) != position || HistoryDealGetInteger(d, DEAL_ENTRY) != DEAL_ENTRY_IN) continue;
      double v = HistoryDealGetDouble(d, DEAL_VOLUME);
      if(openTime == 0)
      {
         openTime = (datetime)HistoryDealGetInteger(d, DEAL_TIME);
         buy = HistoryDealGetInteger(d, DEAL_TYPE) == DEAL_TYPE_BUY;
         sl = HistoryDealGetDouble(d, DEAL_SL);
         tp = HistoryDealGetDouble(d, DEAL_TP);
         comment = HistoryDealGetString(d, DEAL_COMMENT);
      }
      volume += v;
      sum += v * HistoryDealGetDouble(d, DEAL_PRICE);
      cost += HistoryDealGetDouble(d, DEAL_COMMISSION) + HistoryDealGetDouble(d, DEAL_FEE);
   }
   if(volume > 0) openPrice = sum / volume;
}

bool WriteAll()
{
   long login = AccountInfoInteger(ACCOUNT_LOGIN);
   if(login <= 0 || TerminalInfoInteger(TERMINAL_CONNECTED) == 0) return false;
   if(!HistorySelect(0, TimeTradeServer() + 86400)) return false;
   int total = HistoryDealsTotal();
   // Just after the login the history may not have arrived yet
   if(total == 0 && g_wait++ < 30) return false;

   ulong deals[];
   ArrayResize(deals, total);
   for(int i = 0; i < total; i++) deals[i] = HistoryDealGetTicket(i);

   datetime now = TimeTradeServer();
   datetime today = now - now % 86400;
   double deposit = 0, todaySum = 0;
   string rows = "";
   for(int i = 0; i < total; i++)
   {
      ulong d = deals[i];
      long type = HistoryDealGetInteger(d, DEAL_TYPE);
      datetime t = (datetime)HistoryDealGetInteger(d, DEAL_TIME);
      double net = HistoryDealGetDouble(d, DEAL_PROFIT) + HistoryDealGetDouble(d, DEAL_SWAP) + HistoryDealGetDouble(d, DEAL_COMMISSION) + HistoryDealGetDouble(d, DEAL_FEE);
      if(type == DEAL_TYPE_BALANCE || type == DEAL_TYPE_CREDIT) deposit += net;
      if(t >= today) todaySum += net;
      if(type != DEAL_TYPE_BUY && type != DEAL_TYPE_SELL) continue;
      long entry = HistoryDealGetInteger(d, DEAL_ENTRY);
      if(entry == DEAL_ENTRY_IN) continue;

      long position = HistoryDealGetInteger(d, DEAL_POSITION_ID);
      datetime openTime; double openPrice, sl, tp, volume, cost; bool buy; string comment;
      EntryOf(deals, position, openTime, openPrice, buy, sl, tp, volume, cost, comment);
      if(openTime == 0 || volume <= 0) continue;
      double lots = HistoryDealGetDouble(d, DEAL_VOLUME);
      // S/L at the entry. If it was set afterwards, the one at the close
      if(sl <= 0) sl = HistoryDealGetDouble(d, DEAL_SL);
      if(tp <= 0) tp = HistoryDealGetDouble(d, DEAL_TP);
      // The last part of a position keeps the position's number; partial closes before it are <position>01, 02 ...
      int before = 0; bool last = true;
      for(int k = 0; k < total; k++)
      {
         if(k == i || HistoryDealGetInteger(deals[k], DEAL_POSITION_ID) != position || HistoryDealGetInteger(deals[k], DEAL_ENTRY) == DEAL_ENTRY_IN) continue;
         if(k < i) before++; else last = false;
      }
      if(last && PositionSelectByTicket((ulong)position)) last = false;
      string ticket = last ? IntegerToString(position) : IntegerToString(position * 100 + before + 1);
      double commission = cost * lots / volume + HistoryDealGetDouble(d, DEAL_COMMISSION) + HistoryDealGetDouble(d, DEAL_FEE);
      rows += Row(ticket, openTime, buy, lots, HistoryDealGetString(d, DEAL_SYMBOL), openPrice, sl, tp, t,
                  HistoryDealGetDouble(d, DEAL_PRICE), commission, HistoryDealGetDouble(d, DEAL_SWAP), HistoryDealGetDouble(d, DEAL_PROFIT), comment, d);
   }

   // Balance if every open position were closed at its S/L (-1 when one of them has no S/L)
   double balance = AccountInfoDouble(ACCOUNT_BALANCE);
   double stopEquity = balance;
   bool noStop = false;
   for(int i = 0; i < PositionsTotal(); i++)
   {
      ulong t = PositionGetTicket(i);
      if(t == 0) continue;
      bool buy = PositionGetInteger(POSITION_TYPE) == POSITION_TYPE_BUY;
      string symbol = PositionGetString(POSITION_SYMBOL);
      double lots = PositionGetDouble(POSITION_VOLUME), open = PositionGetDouble(POSITION_PRICE_OPEN), sl = PositionGetDouble(POSITION_SL);
      long id = PositionGetInteger(POSITION_IDENTIFIER);
      double p = 0;
      if(sl <= 0 || !OrderCalcProfit(buy ? ORDER_TYPE_BUY : ORDER_TYPE_SELL, symbol, lots, open, sl, p)) noStop = true;
      else stopEquity += p + PositionGetDouble(POSITION_SWAP);
      datetime openTime; double openPrice, s0, t0, volume, cost; bool b0; string c0;
      EntryOf(deals, id, openTime, openPrice, b0, s0, t0, volume, cost, c0);
      rows += Row(IntegerToString(id), (datetime)PositionGetInteger(POSITION_TIME), buy, lots, symbol, open, sl, PositionGetDouble(POSITION_TP), 0, 0,
                  volume > 0 ? cost * lots / volume : 0, PositionGetDouble(POSITION_SWAP), PositionGetDouble(POSITION_PROFIT), PositionGetString(POSITION_COMMENT), 0);
   }

   FolderCreate(Folder);
   string name = Folder + "\\fx_practice_mt5_" + IntegerToString(login) + ".csv";
   int f = FileOpen(name + ".tmp", FILE_WRITE | FILE_TXT | FILE_ANSI, '\t', CP_UTF8);
   if(f == INVALID_HANDLE)
   {
      Print("cannot create ", name, " error ", GetLastError());
      return false;
   }
   FileWriteString(f, "ticket,open_time,type,lots,symbol,open_price,sl,tp,close_time,close_price,commission,swap,profit,comment,deal\r\n");
   // #account,login,company,server,currency,leverage,deposit,balance,equity,stop_equity,day_start_balance,server_time,gmt
   FileWriteString(f, "#account," + IntegerToString(login) + "," + Clean(AccountInfoString(ACCOUNT_COMPANY)) + "," + Clean(AccountInfoString(ACCOUNT_SERVER)) + "," +
                      AccountInfoString(ACCOUNT_CURRENCY) + "," + IntegerToString(AccountInfoInteger(ACCOUNT_LEVERAGE)) + "," + Num(deposit, 2) + "," + Num(balance, 2) + "," +
                      Num(AccountInfoDouble(ACCOUNT_EQUITY), 2) + "," + (noStop ? "-1" : Num(stopEquity, 2)) + "," + Num(balance - todaySum, 2) + "," + Time(now) + "," + Time(TimeGMT()) + "\r\n");
   FileWriteString(f, rows);
   FileClose(f);
   if(!FileMove(name + ".tmp", 0, name, FILE_REWRITE))
   {
      Print("cannot replace ", name, " error ", GetLastError());
      return false;
   }
   return true;
}

void Check()
{
   string s = Signature();
   bool changed = s != g_last;
   int every = PositionsTotal() > 0 ? OpenSec : IdleSec;
   if(!changed && TimeLocal() - g_written < every) return;
   if(!WriteAll()) return;
   if(changed) Print("wrote fx_practice_mt5_", AccountInfoInteger(ACCOUNT_LOGIN), ".csv (balance ", Num(AccountInfoDouble(ACCOUNT_BALANCE), 2), ", open ", PositionsTotal(), ")");
   g_last = s;
   g_written = TimeLocal();
}

int OnInit()
{
   EventSetTimer(1);
   return INIT_SUCCEEDED;
}

void OnDeinit(const int reason) { EventKillTimer(); }
void OnTimer() { Check(); }
