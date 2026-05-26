package main

import (
	"encoding/json"
	"fmt"
	"os"
	"path/filepath"
	"sort"
	"strings"
)

// Config captures the machine-local paths and the cross-machine topology
// qwentize orchestrates. Loaded from ~/.qwentize.json, with sane defaults
// for this box. Unset HFToken falls back to $HF_TOKEN at call time.
type Config struct {
	Models     string            `json:"models"`      // where GGUFs + HF checkouts live
	LlamaCpp   string            `json:"llamacpp"`    // upstream build (llama-server)
	Fork       string            `json:"fork"`        // quivent/llama.cpp clone (MTP build target)
	Patches    string            `json:"patches"`     // qwen-mtp-llamacpp/patches dir
	ConvertPy  string            `json:"convert_py"`  // convert_hf_to_gguf.py to use
	BaseBranch string            `json:"base_branch"` // git ref the MTP patches apply onto
	HFToken    string            `json:"hf_token"`    // optional; else $HF_TOKEN
	Hosts      map[string]string `json:"hosts"`       // alias -> ssh target (mac, gh200, ...)
	Repos      map[string]string `json:"repos"`       // alias -> HF repo id

	// Endpoints names the running servers `qwentize talk` can speak to:
	// alias -> base URL. DefaultEndpoint picks which one when -e is omitted.
	Endpoints       map[string]string `json:"endpoints"`
	DefaultEndpoint string            `json:"default_endpoint"`
}

func defaultConfig() Config {
	home, _ := os.UserHomeDir()
	return Config{
		Models:     filepath.Join(home, "models"),
		LlamaCpp:   filepath.Join(home, "llama.cpp"),
		Fork:       filepath.Join(home, "llama.cpp-quivent"),
		Patches:    filepath.Join(home, "qwen-mtp-llamacpp", "patches"),
		ConvertPy:  filepath.Join(home, "llama.cpp", "convert_hf_to_gguf.py"),
		BaseBranch: "origin/socratic-kv-signals",
		Hosts:      map[string]string{},
		Repos: map[string]string{
			"base35": "Qwen/Qwen3.5-27B",
			"base36": "Qwen/Qwen3.6-27B",
			"huihui": "huihui-ai/Huihui-Qwen3.5-27B-abliterated",
			"awqmtp": "j-a-a-a-y/Qwen3.5-27B-AWQ-4bit-retrained-mtp",
		},
		// matches the `qwentize serve` defaults (host 127.0.0.1, port 8080).
		Endpoints:       map[string]string{"local": "http://127.0.0.1:8080"},
		DefaultEndpoint: "local",
	}
}

func configPath() string {
	home, _ := os.UserHomeDir()
	return filepath.Join(home, ".qwentize.json")
}

func loadConfig() Config {
	c := defaultConfig()
	b, err := os.ReadFile(configPath())
	if err != nil {
		return c
	}
	_ = json.Unmarshal(b, &c) // partial overrides are fine
	return c
}

func (c Config) save() error {
	b, _ := json.MarshalIndent(c, "", "  ")
	return os.WriteFile(configPath(), b, 0o600)
}

// token returns the configured HF token or $HF_TOKEN.
func (c Config) token() string {
	if c.HFToken != "" {
		return c.HFToken
	}
	return os.Getenv("HF_TOKEN")
}

// buildBin returns the path to a binary under the fork's build/bin.
func (c Config) buildBin(name string) string {
	return filepath.Join(c.Fork, "build", "bin", name)
}

// serverBin returns the upstream llama-server path.
func (c Config) serverBin() string {
	return filepath.Join(c.LlamaCpp, "build", "bin", "llama-server")
}

// endpoint resolves a server selector to a (name, baseURL). The selector is an
// endpoint alias, a raw http(s) URL (used verbatim), or "" — which falls back
// to DefaultEndpoint, then to "local".
func (c Config) endpoint(sel string) (name, base string, err error) {
	if strings.HasPrefix(sel, "http://") || strings.HasPrefix(sel, "https://") {
		return sel, strings.TrimRight(sel, "/"), nil
	}
	if sel == "" {
		sel = c.DefaultEndpoint
	}
	if sel == "" {
		sel = "local"
	}
	url, ok := c.Endpoints[sel]
	if !ok {
		return "", "", fmt.Errorf("unknown endpoint %q — see `qwentize talk endpoints`, add one with `qwentize talk add %s <url>`", sel, sel)
	}
	return sel, strings.TrimRight(url, "/"), nil
}

// endpointNames returns the configured endpoint aliases, sorted.
func (c Config) endpointNames() []string {
	names := make([]string, 0, len(c.Endpoints))
	for n := range c.Endpoints {
		names = append(names, n)
	}
	sort.Strings(names)
	return names
}
