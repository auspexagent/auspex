# DeepSeek agent

A small agent that checks Robinhood Chain tokens before it swaps them. The model is DeepSeek V4.1 Flash, hosted by [quotum](https://quotum.org). The facts come from the Auspex MCP server.

One file, no dependencies, Node 20 or newer.

```bash
export QUOTUM_API_KEY=...        # make one at app.quotum.org/keys
node agent.mjs                   # checks NVDA, CASHCAT and DKNG
node agent.mjs AAPL TSLA         # checks the tickers you name
```

## How it works

1. It connects to `https://auspexagent.com/mcp` and reads the list of tools. Only the read-only ones are passed on, so the model can read records but cannot change anything.
2. It hands those tools to DeepSeek as functions. DeepSeek V4.1 Flash can ask for several of them in one turn, so all the tokens are looked up at once, not one after another.
3. The script runs those calls together, gives the answers back, and the model writes one decision for each token, with the source link of every record it used.

The model never gets a wallet or a key to sign with. It reads and decides go or ask.

## The rules it decides by

- **ask**: no Chainlink feed on record, a contract change in the last 7 days, or not in BitGo's custody registry
- **go**: in the registry, a Chainlink feed on record, and no contract change in the last 7 days

These are the rules of this example, not a rating. Change them in `RULES` at the top of `agent.mjs`.

## Settings

| Variable | What it does |
|---|---|
| `QUOTUM_API_KEY` | Required. Your quotum key |
| `MODEL` | Default `officina-deepseek-v4-1-flash-1214-uncensored`. Any model in [the list](https://api.quotum.org/v1/models) that takes tools works |
| `LLM_BASE_URL` | Default `https://api.quotum.org/v1`. Any OpenAI-compatible API with tools works |
| `AUSPEX_URL` | Default `https://auspexagent.com` |
| `MAX_CHARGE_USD` | The most one model call may cost. Default 0.05 |

The Auspex reads need no key. A run uses a few thousand tokens, which fits in quotum's free daily tokens.
