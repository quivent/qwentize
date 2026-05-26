package main

import (
	"bufio"
	"bytes"
	"context"
	"encoding/json"
	"flag"
	"fmt"
	"io"
	"net/http"
	"os"
	"path/filepath"
	"strings"
	"time"

	"github.com/quivent/qwentize/internal/term"
)

// cmdTalk is the client suite: talk to a running qwen/llama server (the one
// `qwentize serve` launches, or any OpenAI-compatible llama.cpp endpoint).
// `ask` is a single prompt; `chat` keeps a running context; `complete` hits
// the native /completion endpoint and reports tok/s. Endpoints are named in
// config so you can point at several boxes (local, mac, gh200, …).
func cmdTalk(cfg Config, args []string) error {
	if len(args) == 0 {
		talkUsage()
		return nil
	}
	sub, rest := args[0], args[1:]
	switch sub {
	case "ask":
		return talkAsk(cfg, rest)
	case "chat":
		return talkChat(cfg, rest)
	case "complete", "raw":
		return talkComplete(cfg, rest)
	case "models":
		return talkModels(cfg, rest)
	case "health", "ping":
		return talkHealth(cfg, rest)
	case "open", "web", "ui":
		return talkOpen(cfg, rest)
	case "endpoints", "ls":
		return talkEndpoints(cfg, rest)
	case "use":
		return talkUse(cfg, rest)
	case "add":
		return talkAdd(cfg, rest)
	case "rm", "remove":
		return talkRm(cfg, rest)
	case "-h", "--help", "help":
		talkUsage()
		return nil
	default:
		return fmt.Errorf("unknown talk subcommand %q — run `qwentize talk help`", sub)
	}
}

func talkUsage() {
	fmt.Printf("%s %s — speak to a running qwen/llama server\n\n", term.Hex(), term.Bold(term.Cyan.S("talk")))
	fmt.Printf("usage: %s %s\n\n", term.Bold("qwentize talk"), term.InkFaint.S("<subcommand> [args]"))
	rows := [][2]string{
		{"ask <prompt>", "single prompt → answer (no history); reads stdin if piped"},
		{"chat", "interactive multi-turn chat that keeps context"},
		{"complete <prompt>", "raw native /completion (base models, MTP) + tok/s"},
		{"models", "list models the endpoint is serving"},
		{"health", "is the endpoint up? (GET /health, /props)"},
		{"open", "open the server's built-in web chat UI in your browser"},
		{"", ""},
		{"endpoints", "list configured servers (★ = default)"},
		{"use <name>", "set the default endpoint"},
		{"add <name> <url>", "add or update an endpoint"},
		{"rm <name>", "remove an endpoint"},
	}
	for _, r := range rows {
		if r[0] == "" {
			fmt.Println()
			continue
		}
		fmt.Printf("  %s %s %s\n", term.Bold(term.Pad(r[0], 20)), term.Cyan.S("│"), r[1])
	}
	fmt.Printf("\ncommon flags: %s  %s  %s  %s  %s\n",
		term.Cyan.S("-e <endpoint|url>"), term.Cyan.S("-m <model>"),
		term.Cyan.S("-s <system>"), term.Cyan.S("--temp"), term.Cyan.S("--max"))
	fmt.Printf("%s\n", term.InkFaint.S("pick a server once with `talk use <name>`, or per-call with -e."))
	fmt.Printf("%s\n", term.InkFaint.S("observing a server (status/metrics/load) lives under `qwentize server`."))
}

// --- shared connection flags ---

type connFlags struct {
	endpoint *string
	model    *string
	system   *string
	temp     *float64
	max      *int
	stream   *bool
	key      *string
}

func bindConn(fs *flag.FlagSet) *connFlags {
	return &connFlags{
		endpoint: fs.String("e", "", "endpoint name or http(s) URL (default: config default_endpoint)"),
		model:    fs.String("m", "", "model name to request (server default if empty)"),
		system:   fs.String("s", "", "system prompt"),
		temp:     fs.Float64("temp", 0.7, "sampling temperature"),
		max:      fs.Int("max", 0, "max tokens to generate (0 = server default)"),
		stream:   fs.Bool("stream", true, "stream tokens as they arrive"),
		key:      fs.String("key", os.Getenv("QWENTIZE_API_KEY"), "bearer API key (default $QWENTIZE_API_KEY)"),
	}
}

// --- chat wire types ---

type chatMsg struct {
	Role    string `json:"role"`
	Content string `json:"content"`
}

type chatReq struct {
	Model         string      `json:"model,omitempty"`
	Messages      []chatMsg   `json:"messages"`
	Stream        bool        `json:"stream"`
	Temperature   float64     `json:"temperature"`
	MaxTokens     int         `json:"max_tokens,omitempty"`
	StreamOptions *streamOpts `json:"stream_options,omitempty"`
}

// streamOpts asks the server to include a usage block in the final SSE chunk
// (used by `talk bench` for an exact token count).
type streamOpts struct {
	IncludeUsage bool `json:"include_usage"`
}

// streamChat POSTs /v1/chat/completions with stream=true, calling onTok for
// each delta. Returns the accumulated assistant text.
func streamChat(base, key string, req chatReq, onTok func(string)) (string, error) {
	req.Stream = true
	var b strings.Builder
	err := postStream(base, "/v1/chat/completions", key, req, func(payload []byte) bool {
		var c struct {
			Choices []struct {
				Delta struct {
					Content string `json:"content"`
				} `json:"delta"`
			} `json:"choices"`
		}
		if json.Unmarshal(payload, &c) != nil || len(c.Choices) == 0 {
			return true
		}
		if t := c.Choices[0].Delta.Content; t != "" {
			b.WriteString(t)
			onTok(t)
		}
		return true
	})
	return b.String(), err
}

// blockingChat POSTs /v1/chat/completions with stream=false and returns the
// full assistant message.
func blockingChat(base, key string, req chatReq) (string, error) {
	req.Stream = false
	var out struct {
		Choices []struct {
			Message chatMsg `json:"message"`
		} `json:"choices"`
		Error *struct {
			Message string `json:"message"`
		} `json:"error"`
	}
	if err := postJSON(base, "/v1/chat/completions", key, req, &out); err != nil {
		return "", err
	}
	if out.Error != nil {
		return "", fmt.Errorf("server: %s", out.Error.Message)
	}
	if len(out.Choices) == 0 {
		return "", fmt.Errorf("server returned no choices")
	}
	return out.Choices[0].Message.Content, nil
}

// --- ask: one prompt, one answer ---

func talkAsk(cfg Config, args []string) error {
	fs := flag.NewFlagSet("talk ask", flag.ExitOnError)
	cf := bindConn(fs)
	_ = fs.Parse(args)

	prompt := strings.TrimSpace(strings.Join(fs.Args(), " "))
	if prompt == "" {
		// allow piping: `echo "..." | qwentize talk ask`
		if fi, _ := os.Stdin.Stat(); fi != nil && fi.Mode()&os.ModeCharDevice == 0 {
			b, _ := io.ReadAll(os.Stdin)
			prompt = strings.TrimSpace(string(b))
		}
	}
	if prompt == "" {
		return fmt.Errorf("usage: qwentize talk ask [-e endpoint -s system] <prompt>   (or pipe it in)")
	}

	name, base, err := cfg.endpoint(*cf.endpoint)
	if err != nil {
		return err
	}
	msgs := buildMessages(*cf.system, prompt)
	req := chatReq{Model: *cf.model, Messages: msgs, Temperature: *cf.temp, MaxTokens: *cf.max}

	fmt.Printf("%s %s %s\n", term.InkFaint.S("ask → ")+term.Cyan.S(name), term.Cyan.S("│"), term.InkFaint.S(base))
	if !*cf.stream {
		ans, err := blockingChat(base, *cf.key, req)
		if err != nil {
			return err
		}
		fmt.Println(strings.TrimSpace(ans))
		return nil
	}
	_, err = streamChat(base, *cf.key, req, func(t string) { fmt.Print(t) })
	fmt.Println()
	return err
}

func buildMessages(system, user string) []chatMsg {
	var m []chatMsg
	if system != "" {
		m = append(m, chatMsg{"system", system})
	}
	return append(m, chatMsg{"user", user})
}

// --- chat: interactive, keeps context ---

func talkChat(cfg Config, args []string) error {
	fs := flag.NewFlagSet("talk chat", flag.ExitOnError)
	cf := bindConn(fs)
	_ = fs.Parse(args)

	name, base, err := cfg.endpoint(*cf.endpoint)
	if err != nil {
		return err
	}

	var history []chatMsg
	if *cf.system != "" {
		history = append(history, chatMsg{"system", *cf.system})
	}

	term.Section("chat — " + name)
	term.KV("endpoint", term.Cyan.S(base))
	if *cf.model != "" {
		term.KV("model", term.Cyan.S(*cf.model))
	}
	if *cf.system != "" {
		term.KV("system", term.Italic(trunc(*cf.system, 48)))
	}
	term.Info(term.InkFaint.S("/help for commands, /exit (or Ctrl-D) to quit"))

	in := bufio.NewReader(os.Stdin)
	for {
		// gold honeycomb caret: ⬢ you ›
		fmt.Printf("\n%s %s %s ", term.Hex(), term.Bold(term.Gold.S("you")), term.InkFaint.S("›"))
		line, err := in.ReadString('\n')
		if err == io.EOF {
			fmt.Println()
			return nil
		}
		if err != nil {
			return err
		}
		line = strings.TrimSpace(line)
		if line == "" {
			continue
		}
		if strings.HasPrefix(line, "/") {
			quit, herr := chatSlash(cfg, line, &history, &name, &base, cf.model)
			if herr != nil {
				term.Warn(herr.Error())
			}
			if quit {
				return nil
			}
			continue
		}

		history = append(history, chatMsg{"user", line})
		req := chatReq{Model: *cf.model, Messages: history, Temperature: *cf.temp, MaxTokens: *cf.max}
		// assistant label in cyan; streamed tokens stay default Ink.
		label := "qwen"
		if *cf.model != "" {
			label = *cf.model
		}
		fmt.Printf("%s %s %s ", term.Hex(), term.Bold(term.Cyan.S(label)), term.InkFaint.S("›"))
		ans, err := streamChat(base, *cf.key, req, func(t string) { fmt.Print(t) })
		fmt.Println()
		if err != nil {
			term.Fail(err.Error())
			history = history[:len(history)-1] // drop the unanswered user turn
			continue
		}
		history = append(history, chatMsg{"assistant", strings.TrimSpace(ans)})
	}
}

// chatSlash handles in-REPL slash commands. Returns quit=true to leave.
func chatSlash(cfg Config, line string, history *[]chatMsg, name, base *string, model *string) (bool, error) {
	cmd, arg, _ := strings.Cut(line, " ")
	arg = strings.TrimSpace(arg)
	switch cmd {
	case "/exit", "/quit", "/q":
		return true, nil
	case "/help", "/?":
		cmds := func(pairs ...[2]string) string {
			var b strings.Builder
			for i, p := range pairs {
				if i > 0 {
					b.WriteString(term.InkFaint.S("   "))
				}
				b.WriteString(term.Bold(term.Gold.S(p[0])) + " " + term.InkFaint.S(p[1]))
			}
			return b.String()
		}
		fmt.Printf("  %s\n", cmds([2]string{"/reset", "clear history"}, [2]string{"/system <text>", "set system"}, [2]string{"/model <name>", "set model"}))
		fmt.Printf("  %s\n", cmds([2]string{"/endpoint <name>", "switch server"}, [2]string{"/save [file]", "dump transcript"}, [2]string{"/exit", "quit"}))
	case "/reset":
		var sys []chatMsg
		for _, m := range *history {
			if m.Role == "system" {
				sys = append(sys, m)
			}
		}
		*history = sys
		term.Ok("history cleared")
	case "/system":
		var rest []chatMsg
		for _, m := range *history {
			if m.Role != "system" {
				rest = append(rest, m)
			}
		}
		if arg != "" {
			rest = append([]chatMsg{{"system", arg}}, rest...)
			term.Ok("system prompt set")
		} else {
			term.Ok("system prompt cleared")
		}
		*history = rest
	case "/model":
		*model = arg
		term.Ok("model → " + term.Cyan.S(arg))
	case "/endpoint":
		n, b, err := cfg.endpoint(arg)
		if err != nil {
			return false, err
		}
		*name, *base = n, b
		term.Ok("endpoint → " + term.Cyan.S(n) + " " + term.InkFaint.S("("+b+")"))
	case "/save":
		path := arg
		if path == "" {
			path = filepath.Join(".", "qwentize-chat-"+time.Now().Format("20060102-150405")+".md")
		}
		if err := saveTranscript(path, *history); err != nil {
			return false, err
		}
		term.Ok("saved → " + term.Cyan.S(path))
	default:
		return false, fmt.Errorf("unknown command %q — /help for the list", cmd)
	}
	return false, nil
}

func saveTranscript(path string, history []chatMsg) error {
	var b strings.Builder
	b.WriteString("# qwentize chat — " + time.Now().Format(time.RFC3339) + "\n\n")
	for _, m := range history {
		b.WriteString("**" + m.Role + ":** " + m.Content + "\n\n")
	}
	return os.WriteFile(path, []byte(b.String()), 0o644)
}

// --- complete: native /completion (raw prompt, base/MTP models) ---

func talkComplete(cfg Config, args []string) error {
	fs := flag.NewFlagSet("talk complete", flag.ExitOnError)
	cf := bindConn(fs)
	_ = fs.Parse(args)
	prompt := strings.Join(fs.Args(), " ")
	if strings.TrimSpace(prompt) == "" {
		if fi, _ := os.Stdin.Stat(); fi != nil && fi.Mode()&os.ModeCharDevice == 0 {
			b, _ := io.ReadAll(os.Stdin)
			prompt = string(b)
		}
	}
	if strings.TrimSpace(prompt) == "" {
		return fmt.Errorf("usage: qwentize talk complete [-e endpoint --max N] <prompt>")
	}

	name, base, err := cfg.endpoint(*cf.endpoint)
	if err != nil {
		return err
	}
	nPredict := *cf.max
	if nPredict == 0 {
		nPredict = 256
	}
	body := map[string]any{
		"prompt":      prompt,
		"n_predict":   nPredict,
		"temperature": *cf.temp,
		"stream":      true,
	}
	fmt.Printf("%s %s %s\n", term.InkFaint.S("complete → ")+term.Cyan.S(name), term.Cyan.S("│"), term.InkFaint.S(base))

	var tps float64
	err = postStream(base, "/completion", *cf.key, body, func(payload []byte) bool {
		var c struct {
			Content string `json:"content"`
			Stop    bool   `json:"stop"`
			Timings struct {
				PredictedPerSecond float64 `json:"predicted_per_second"`
			} `json:"timings"`
		}
		if json.Unmarshal(payload, &c) != nil {
			return true
		}
		fmt.Print(c.Content)
		if c.Stop && c.Timings.PredictedPerSecond > 0 {
			tps = c.Timings.PredictedPerSecond
		}
		return true
	})
	fmt.Println()
	if tps > 0 {
		term.Info(term.Gold.S(fmt.Sprintf("%.1f", tps)) + term.InkFaint.S(" tok/s"))
	}
	return err
}

// --- models / health ---

func talkModels(cfg Config, args []string) error {
	fs := flag.NewFlagSet("talk models", flag.ExitOnError)
	ep := fs.String("e", "", "endpoint name or URL")
	key := fs.String("key", os.Getenv("QWENTIZE_API_KEY"), "bearer API key")
	_ = fs.Parse(args)
	name, base, err := cfg.endpoint(*ep)
	if err != nil {
		return err
	}
	var out struct {
		Data []struct {
			ID string `json:"id"`
		} `json:"data"`
	}
	if err := getJSON(base, "/v1/models", *key, &out); err != nil {
		return err
	}
	term.Section("models on " + name)
	if len(out.Data) == 0 {
		term.Info(term.InkFaint.S("(none reported)"))
		return nil
	}
	// the endpoint answered, so every listed model is served & up.
	tbl := term.NewTable("model", "url", "status")
	for _, m := range out.Data {
		tbl.Row(term.Cyan.S(m.ID), term.InkFaint.S(base), term.Jade.S("● up"))
	}
	fmt.Print(tbl.Render())
	return nil
}

func talkHealth(cfg Config, args []string) error {
	fs := flag.NewFlagSet("talk health", flag.ExitOnError)
	ep := fs.String("e", "", "endpoint name or URL")
	key := fs.String("key", os.Getenv("QWENTIZE_API_KEY"), "bearer API key")
	_ = fs.Parse(args)
	name, base, err := cfg.endpoint(*ep)
	if err != nil {
		return err
	}
	term.Section("health — " + name)
	term.KV("endpoint", term.Cyan.S(base))
	var h struct {
		Status string `json:"status"`
	}
	if err := getJSON(base, "/health", *key, &h); err != nil {
		// loss ○ down
		term.KV("status", term.Loss.S("○ down"))
		term.Fail("unreachable: " + err.Error())
		return nil
	}
	if h.Status == "" {
		h.Status = "ok"
	}
	// jade ● up
	term.KV("status", term.Jade.S("● up")+term.InkFaint.S(" ("+h.Status+")"))

	var p struct {
		Model string `json:"model_path"`
	}
	if getJSON(base, "/props", *key, &p) == nil && p.Model != "" {
		term.KV("model", term.Cyan.S(filepath.Base(p.Model)))
	}
	return nil
}

// --- endpoint management ---

func talkEndpoints(cfg Config, args []string) error {
	term.Section("endpoints")
	names := cfg.endpointNames()
	if len(names) == 0 {
		term.Info(term.InkFaint.S("(none — add one with `qwentize talk add <name> <url>`)"))
		return nil
	}
	// name | url | status — ★ marks the default (no health probe; that's `talk health`).
	tbl := term.NewTable("name", "url", "")
	for _, n := range names {
		label := term.Bold(n)
		tag := ""
		if n == cfg.DefaultEndpoint {
			label = term.Gold.S("★ ") + term.Bold(term.Gold.S(n))
			tag = term.Jade.S("default")
		}
		tbl.Row(label, term.Cyan.S(cfg.Endpoints[n]), tag)
	}
	fmt.Print(tbl.Render())
	return nil
}

func talkUse(cfg Config, args []string) error {
	if len(args) < 1 {
		return fmt.Errorf("usage: qwentize talk use <name>")
	}
	name := args[0]
	if _, ok := cfg.Endpoints[name]; !ok {
		return fmt.Errorf("no endpoint %q — add it first: `qwentize talk add %s <url>`", name, name)
	}
	cfg.DefaultEndpoint = name
	if err := cfg.save(); err != nil {
		return err
	}
	term.Ok("default endpoint → " + term.Cyan.S(name) + " " + term.InkFaint.S("("+cfg.Endpoints[name]+")"))
	return nil
}

func talkAdd(cfg Config, args []string) error {
	if len(args) < 2 {
		return fmt.Errorf("usage: qwentize talk add <name> <url>   (e.g. talk add mac http://192.168.1.42:8080)")
	}
	name, url := args[0], normalizeURL(args[1])
	if cfg.Endpoints == nil {
		cfg.Endpoints = map[string]string{}
	}
	_, existed := cfg.Endpoints[name]
	cfg.Endpoints[name] = url
	if cfg.DefaultEndpoint == "" {
		cfg.DefaultEndpoint = name
	}
	if err := cfg.save(); err != nil {
		return err
	}
	verb := "added"
	if existed {
		verb = "updated"
	}
	term.Ok(fmt.Sprintf("%s endpoint %s → %s", verb, term.Bold(name), term.Cyan.S(url)))
	return nil
}

func talkRm(cfg Config, args []string) error {
	if len(args) < 1 {
		return fmt.Errorf("usage: qwentize talk rm <name>")
	}
	name := args[0]
	if _, ok := cfg.Endpoints[name]; !ok {
		return fmt.Errorf("no endpoint %q", name)
	}
	delete(cfg.Endpoints, name)
	if cfg.DefaultEndpoint == name {
		cfg.DefaultEndpoint = ""
		if rest := cfg.endpointNames(); len(rest) > 0 {
			cfg.DefaultEndpoint = rest[0]
		}
	}
	if err := cfg.save(); err != nil {
		return err
	}
	term.Ok("removed endpoint " + term.Bold(name))
	if cfg.DefaultEndpoint != "" {
		term.Info(term.InkFaint.S("default is now ") + term.Cyan.S(cfg.DefaultEndpoint))
	}
	return nil
}

func normalizeURL(s string) string {
	if !strings.HasPrefix(s, "http://") && !strings.HasPrefix(s, "https://") {
		s = "http://" + s
	}
	return strings.TrimRight(s, "/")
}

// --- low-level HTTP ---

// postStream POSTs body as JSON and feeds each SSE `data:` payload to onLine
// until [DONE] or the stream ends. onLine returns false to stop early.
func postStream(base, path, key string, body any, onLine func([]byte) bool) error {
	return postStreamCtx(context.Background(), base, path, key, body, onLine)
}

// postStreamCtx is postStream with a caller-supplied context (for timeouts).
func postStreamCtx(ctx context.Context, base, path, key string, body any, onLine func([]byte) bool) error {
	b, _ := json.Marshal(body)
	req, err := http.NewRequestWithContext(ctx, "POST", base+path, bytes.NewReader(b))
	if err != nil {
		return err
	}
	req.Header.Set("Content-Type", "application/json")
	req.Header.Set("Accept", "text/event-stream")
	if key != "" {
		req.Header.Set("Authorization", "Bearer "+key)
	}
	resp, err := http.DefaultClient.Do(req)
	if err != nil {
		return connErr(base, err)
	}
	defer resp.Body.Close()
	if resp.StatusCode != http.StatusOK {
		msg, _ := io.ReadAll(io.LimitReader(resp.Body, 1<<12))
		return fmt.Errorf("%s%s: %s", base, path, httpErr(resp.StatusCode, msg))
	}
	sc := bufio.NewScanner(resp.Body)
	sc.Buffer(make([]byte, 1<<20), 1<<20)
	for sc.Scan() {
		line := strings.TrimSpace(sc.Text())
		if !strings.HasPrefix(line, "data:") {
			continue
		}
		payload := strings.TrimSpace(line[len("data:"):])
		if payload == "[DONE]" {
			break
		}
		if !onLine([]byte(payload)) {
			break
		}
	}
	return sc.Err()
}

// postJSON POSTs body as JSON and decodes a JSON response into v.
func postJSON(base, path, key string, body, v any) error {
	b, _ := json.Marshal(body)
	req, err := http.NewRequest("POST", base+path, bytes.NewReader(b))
	if err != nil {
		return err
	}
	req.Header.Set("Content-Type", "application/json")
	if key != "" {
		req.Header.Set("Authorization", "Bearer "+key)
	}
	cl := &http.Client{Timeout: 5 * time.Minute}
	resp, err := cl.Do(req)
	if err != nil {
		return connErr(base, err)
	}
	defer resp.Body.Close()
	data, _ := io.ReadAll(resp.Body)
	if resp.StatusCode != http.StatusOK {
		return fmt.Errorf("%s%s: %s", base, path, httpErr(resp.StatusCode, data))
	}
	return json.Unmarshal(data, v)
}

// getJSON GETs path and decodes JSON into v, with a short timeout.
func getJSON(base, path, key string, v any) error {
	req, err := http.NewRequest("GET", base+path, nil)
	if err != nil {
		return err
	}
	if key != "" {
		req.Header.Set("Authorization", "Bearer "+key)
	}
	cl := &http.Client{Timeout: 10 * time.Second}
	resp, err := cl.Do(req)
	if err != nil {
		return connErr(base, err)
	}
	defer resp.Body.Close()
	data, _ := io.ReadAll(resp.Body)
	if resp.StatusCode != http.StatusOK {
		return fmt.Errorf("%s: %s", base+path, httpErr(resp.StatusCode, data))
	}
	return json.Unmarshal(data, v)
}

func connErr(base string, err error) error {
	return fmt.Errorf("cannot reach %s (%v) — is the server up? `qwentize serve <model.gguf>`", base, err)
}

// httpErr pulls a useful message out of an error response body.
func httpErr(code int, body []byte) string {
	var e struct {
		Error struct {
			Message string `json:"message"`
		} `json:"error"`
		Message string `json:"message"`
	}
	if json.Unmarshal(body, &e) == nil {
		if e.Error.Message != "" {
			return fmt.Sprintf("HTTP %d: %s", code, e.Error.Message)
		}
		if e.Message != "" {
			return fmt.Sprintf("HTTP %d: %s", code, e.Message)
		}
	}
	s := strings.TrimSpace(string(body))
	if len(s) > 200 {
		s = s[:200] + "…"
	}
	if s == "" {
		return fmt.Sprintf("HTTP %d", code)
	}
	return fmt.Sprintf("HTTP %d: %s", code, s)
}
