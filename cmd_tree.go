package main

import (
	"context"
	"encoding/json"
	"flag"
	"fmt"
	"net/http"
	"os"
	"path/filepath"
	"sort"
	"strings"
	"time"

	"github.com/quivent/qwentize/internal/gguf"
	"github.com/quivent/qwentize/internal/term"
)

// cmdTree renders the whole qwentize "hive" — models, builds, endpoints, and
// the pipeline — as one colored tree rooted at this host. It mirrors the
// discovery logic in `status`/`doctor` so the two agree, degrades to dim
// "none" leaves when dirs are absent, and never errors on missing data.
func cmdTree(cfg Config, args []string) error {
	fs := flag.NewFlagSet("tree", flag.ExitOnError)
	onlyModels := fs.Bool("models", false, "only the models subtree")
	onlyBuilds := fs.Bool("builds", false, "only the builds subtree")
	onlyEndpoints := fs.Bool("endpoints", false, "only the endpoints subtree")
	probe := fs.Bool("probe", true, "ping each endpoint's /health (short timeout)")
	noProbe := fs.Bool("no-probe", false, "skip health probing — instant/offline")
	asJSON := fs.Bool("json", false, "emit a plain JSON tree (no color)")
	_ = fs.Parse(args)

	if *noProbe {
		*probe = false
	}
	// a section flag restricts the tree to just that branch; absent any flag
	// we show the whole hive.
	all := !*onlyModels && !*onlyBuilds && !*onlyEndpoints

	host, _ := os.Hostname()
	if host == "" {
		host = "this host"
	}

	if *asJSON {
		return treeJSON(cfg, host, all, *onlyModels, *onlyBuilds, *onlyEndpoints, *probe)
	}

	root := term.NewNode("qwentize · "+host).With(term.Gold, "")
	if all || *onlyModels {
		root.Add(modelsNode(cfg))
	}
	if all || *onlyBuilds {
		root.Add(buildsNode(cfg))
	}
	if all || *onlyEndpoints {
		root.Add(endpointsNode(cfg, *probe))
	}
	if all {
		root.Add(pipelineNode())
	}
	fmt.Println(root.Render())
	return nil
}

// --- models ---

// modelInfo is the per-GGUF summary shared by the colored and JSON renderers.
type modelInfo struct {
	name   string
	size   int64
	layers int
	params uint64
	quant  string
	hasMTP bool
	err    string
}

// scanModels enumerates *.gguf under cfg.Models, mirroring cmdStatus.
func scanModels(cfg Config) []modelInfo {
	ents, err := os.ReadDir(cfg.Models)
	if err != nil {
		return nil
	}
	var out []modelInfo
	for _, e := range ents {
		if !strings.HasSuffix(e.Name(), ".gguf") {
			continue
		}
		mi := modelInfo{name: e.Name()}
		if fi, err := e.Info(); err == nil {
			mi.size = fi.Size()
		}
		g, err := gguf.Open(filepath.Join(cfg.Models, e.Name()))
		if err != nil {
			mi.err = err.Error()
			out = append(out, mi)
			continue
		}
		mi.layers = g.Layers()
		mi.params = g.Params()
		mi.quant = dominantQuant(g)
		mi.hasMTP, _ = g.MTPHead()
		out = append(out, mi)
	}
	return out
}

// dominantQuant returns the quant-type name holding the most params.
func dominantQuant(g *gguf.File) string {
	best, bestP := "", uint64(0)
	for name, st := range g.TypeMix() {
		if st.Params > bestP {
			best, bestP = name, st.Params
		}
	}
	return best
}

func modelsNode(cfg Config) *term.Node {
	n := term.NewNode("Models").With(term.Gold, cfg.Models)
	mods := scanModels(cfg)
	if len(mods) == 0 {
		n.Child("(none)").With(term.InkFaint, "no .gguf files")
		return n
	}
	// sort: MTP-bearing first, then by name, so the head-bearing models lead.
	sort.Slice(mods, func(i, j int) bool {
		if mods[i].hasMTP != mods[j].hasMTP {
			return mods[i].hasMTP
		}
		return mods[i].name < mods[j].name
	})
	for _, m := range mods {
		if m.err != "" {
			n.Child(m.name).With(term.Loss, "unreadable · "+m.err)
			continue
		}
		c := term.Cyan
		tag := "head-less"
		if m.hasMTP {
			c = term.Jade
			tag = "MTP head"
		}
		detail := fmt.Sprintf("%s · %s · %s · %d layers", tag, billions(m.params), humanBytes(m.size), m.layers)
		if m.quant != "" {
			detail = fmt.Sprintf("%s · %s · %s · %s · %d layers", tag, billions(m.params), m.quant, humanBytes(m.size), m.layers)
		}
		n.Child(m.name).With(c, detail)
	}
	return n
}

// --- builds ---

// buildEntry names a llama.cpp binary and whether it exists on disk.
type buildEntry struct {
	label string
	path  string
}

func buildEntries(cfg Config) []buildEntry {
	return []buildEntry{
		{"llama-mtp-speculative", cfg.buildBin("llama-mtp-speculative")},
		{"llama-server (upstream)", cfg.serverBin()},
	}
}

func buildsNode(cfg Config) *term.Node {
	n := term.NewNode("Builds").With(term.Gold, cfg.Fork)
	for _, b := range buildEntries(cfg) {
		if exists(b.path) {
			n.Child(b.label).With(term.Jade, "built · "+b.path)
		} else {
			n.Child(b.label).With(term.Loss, "not built · "+b.path)
		}
	}
	return n
}

// --- endpoints ---

// epStatus is a probed endpoint health state.
type epStatus int

const (
	epUnknown epStatus = iota // not probed
	epUp
	epDown
)

// probeEndpoint pings GET /health with a short timeout, mirroring `talk health`.
func probeEndpoint(base string) epStatus {
	ctx, cancel := context.WithTimeout(context.Background(), 1500*time.Millisecond)
	defer cancel()
	req, err := http.NewRequestWithContext(ctx, "GET", base+"/health", nil)
	if err != nil {
		return epDown
	}
	resp, err := http.DefaultClient.Do(req)
	if err != nil {
		return epDown
	}
	defer resp.Body.Close()
	if resp.StatusCode == http.StatusOK {
		return epUp
	}
	return epDown
}

func endpointsNode(cfg Config, probe bool) *term.Node {
	n := term.NewNode("Endpoints").With(term.Gold, "from config")
	names := cfg.endpointNames()
	if len(names) == 0 {
		n.Child("(none)").With(term.InkFaint, "add one with `qwentize talk add <name> <url>`")
		return n
	}
	for _, name := range names {
		base := strings.TrimRight(cfg.Endpoints[name], "/")
		label := name
		if name == cfg.DefaultEndpoint {
			label = name + " ★"
		}
		c, mark := term.Cyan, "○ unknown"
		if probe {
			switch probeEndpoint(base) {
			case epUp:
				c, mark = term.Jade, "● up"
			case epDown:
				c, mark = term.Loss, "○ down"
			default:
				c, mark = term.InkFaint, "○ unknown"
			}
		}
		n.Child(label).With(c, base+"   "+mark)
	}
	return n
}

// --- pipeline ---

func pipelineNode() *term.Node {
	n := term.NewNode("Pipeline").With(term.Gold, "»»———→")
	n.Child("train on M4").With(term.Cyan, "remote MTP head training")
	n.Child("convert").With(term.Cyan, "HF → head-bearing GGUF, quantize")
	n.Child("patch + build").With(term.Cyan, "MTP series → llama-mtp-speculative")
	n.Child("serve here").With(term.Cyan, "speculative decoding on this box")
	return n
}

// --- JSON (no color, ever) ---

// jnode is the plain JSON shape emitted by `tree --json`.
type jnode struct {
	Label  string  `json:"label"`
	Detail string  `json:"detail,omitempty"`
	Kids   []jnode `json:"children,omitempty"`
}

func treeJSON(cfg Config, host string, all, onlyModels, onlyBuilds, onlyEndpoints, probe bool) error {
	root := jnode{Label: "qwentize · " + host}

	if all || onlyModels {
		m := jnode{Label: "Models", Detail: cfg.Models}
		mods := scanModels(cfg)
		sort.Slice(mods, func(i, j int) bool {
			if mods[i].hasMTP != mods[j].hasMTP {
				return mods[i].hasMTP
			}
			return mods[i].name < mods[j].name
		})
		for _, mi := range mods {
			if mi.err != "" {
				m.Kids = append(m.Kids, jnode{Label: mi.name, Detail: "unreadable: " + mi.err})
				continue
			}
			tag := "head-less"
			if mi.hasMTP {
				tag = "MTP head"
			}
			detail := fmt.Sprintf("%s · %s · %d layers", tag, billions(mi.params), mi.layers)
			if mi.quant != "" {
				detail = fmt.Sprintf("%s · %s · %s · %d layers", tag, billions(mi.params), mi.quant, mi.layers)
			}
			m.Kids = append(m.Kids, jnode{Label: mi.name, Detail: detail})
		}
		root.Kids = append(root.Kids, m)
	}

	if all || onlyBuilds {
		b := jnode{Label: "Builds", Detail: cfg.Fork}
		for _, be := range buildEntries(cfg) {
			state := "not built"
			if exists(be.path) {
				state = "built"
			}
			b.Kids = append(b.Kids, jnode{Label: be.label, Detail: state + ": " + be.path})
		}
		root.Kids = append(root.Kids, b)
	}

	if all || onlyEndpoints {
		e := jnode{Label: "Endpoints"}
		for _, name := range cfg.endpointNames() {
			base := strings.TrimRight(cfg.Endpoints[name], "/")
			state := "unknown"
			if probe {
				switch probeEndpoint(base) {
				case epUp:
					state = "up"
				case epDown:
					state = "down"
				}
			}
			detail := base + " · " + state
			if name == cfg.DefaultEndpoint {
				detail += " · default"
			}
			e.Kids = append(e.Kids, jnode{Label: name, Detail: detail})
		}
		root.Kids = append(root.Kids, e)
	}

	if all {
		root.Kids = append(root.Kids, jnode{
			Label:  "Pipeline",
			Detail: "train on M4 → convert → patch+build → serve here",
		})
	}

	enc := json.NewEncoder(os.Stdout)
	enc.SetIndent("", "  ")
	return enc.Encode(root)
}
