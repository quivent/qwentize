// Package gguf is a minimal, dependency-free reader for the GGUF header.
// It parses metadata key/values and tensor names — enough to answer the
// question that matters for MTP speculative decoding: does this model
// carry a NextN/MTP head, or is it a head-less base?
package gguf

import (
	"bufio"
	"encoding/binary"
	"fmt"
	"io"
	"os"
	"strings"
)

const magic = 0x46554747 // "GGUF" little-endian

// value type tags from the GGUF spec.
const (
	tUint8 uint32 = iota
	tInt8
	tUint16
	tInt16
	tUint32
	tInt32
	tFloat32
	tBool
	tString
	tArray
	tUint64
	tInt64
	tFloat64
)

// File holds the parsed header.
type File struct {
	Version     uint32
	TensorCount uint64
	KV          map[string]any // scalars kept verbatim; arrays kept as Array{}
	Tensors     []Tensor
}

// Tensor is one entry from the GGUF tensor table.
type Tensor struct {
	Name string
	Dims []uint64
	Type uint32
}

// Elems returns the element count (product of dims).
func (t Tensor) Elems() uint64 {
	n := uint64(1)
	for _, d := range t.Dims {
		n *= d
	}
	return n
}

// Array summarises an array-valued KV without holding every element.
type Array struct {
	ElemType uint32
	Len      uint64
}

type reader struct {
	r *bufio.Reader
}

func (rd *reader) u32() (uint32, error) {
	var b [4]byte
	if _, err := io.ReadFull(rd.r, b[:]); err != nil {
		return 0, err
	}
	return binary.LittleEndian.Uint32(b[:]), nil
}

func (rd *reader) u64() (uint64, error) {
	var b [8]byte
	if _, err := io.ReadFull(rd.r, b[:]); err != nil {
		return 0, err
	}
	return binary.LittleEndian.Uint64(b[:]), nil
}

func (rd *reader) str() (string, error) {
	n, err := rd.u64()
	if err != nil {
		return "", err
	}
	if n > 1<<30 {
		return "", fmt.Errorf("string length %d too large", n)
	}
	b := make([]byte, n)
	if _, err := io.ReadFull(rd.r, b); err != nil {
		return "", err
	}
	return string(b), nil
}

// skipScalar advances past a fixed-width scalar; returns its decoded value
// when small/useful (ints + strings + bools), nil otherwise.
func (rd *reader) value(t uint32) (any, error) {
	switch t {
	case tUint8, tInt8, tBool:
		b := make([]byte, 1)
		_, err := io.ReadFull(rd.r, b)
		return uint64(b[0]), err
	case tUint16, tInt16:
		b := make([]byte, 2)
		_, err := io.ReadFull(rd.r, b)
		return uint64(binary.LittleEndian.Uint16(b)), err
	case tUint32, tInt32, tFloat32:
		v, err := rd.u32()
		return uint64(v), err
	case tUint64, tInt64, tFloat64:
		v, err := rd.u64()
		return v, err
	case tString:
		return rd.str()
	case tArray:
		et, err := rd.u32()
		if err != nil {
			return nil, err
		}
		n, err := rd.u64()
		if err != nil {
			return nil, err
		}
		for i := uint64(0); i < n; i++ {
			if _, err := rd.value(et); err != nil {
				return nil, err
			}
		}
		return Array{ElemType: et, Len: n}, nil
	default:
		return nil, fmt.Errorf("unknown value type %d", t)
	}
}

// Open parses just the header of a GGUF file.
func Open(path string) (*File, error) {
	f, err := os.Open(path)
	if err != nil {
		return nil, err
	}
	defer f.Close()

	rd := &reader{r: bufio.NewReaderSize(f, 1<<20)}
	m, err := rd.u32()
	if err != nil {
		return nil, err
	}
	if m != magic {
		return nil, fmt.Errorf("not a GGUF file (bad magic 0x%08x)", m)
	}
	out := &File{KV: map[string]any{}}
	if out.Version, err = rd.u32(); err != nil {
		return nil, err
	}
	if out.TensorCount, err = rd.u64(); err != nil {
		return nil, err
	}
	kvCount, err := rd.u64()
	if err != nil {
		return nil, err
	}
	for i := uint64(0); i < kvCount; i++ {
		key, err := rd.str()
		if err != nil {
			return nil, fmt.Errorf("kv[%d] key: %w", i, err)
		}
		t, err := rd.u32()
		if err != nil {
			return nil, fmt.Errorf("kv[%d] type: %w", i, err)
		}
		v, err := rd.value(t)
		if err != nil {
			return nil, fmt.Errorf("kv[%d] %q value: %w", i, key, err)
		}
		out.KV[key] = v
	}
	for i := uint64(0); i < out.TensorCount; i++ {
		name, err := rd.str()
		if err != nil {
			return nil, fmt.Errorf("tensor[%d] name: %w", i, err)
		}
		nd, err := rd.u32()
		if err != nil {
			return nil, err
		}
		dims := make([]uint64, nd)
		for d := uint32(0); d < nd; d++ {
			if dims[d], err = rd.u64(); err != nil {
				return nil, err
			}
		}
		dtype, err := rd.u32()
		if err != nil {
			return nil, err
		}
		if _, err := rd.u64(); err != nil { // offset
			return nil, err
		}
		out.Tensors = append(out.Tensors, Tensor{Name: name, Dims: dims, Type: dtype})
	}
	return out, nil
}

// Arch returns general.architecture, or "" if absent.
func (f *File) Arch() string {
	if s, ok := f.KV["general.architecture"].(string); ok {
		return s
	}
	return ""
}

// Str returns a string KV.
func (f *File) Str(key string) string {
	s, _ := f.KV[key].(string)
	return s
}

// Uint returns an unsigned integer KV (0 if absent/other type).
func (f *File) Uint(key string) uint64 {
	if v, ok := f.KV[key].(uint64); ok {
		return v
	}
	return 0
}

// Layers reports the block count: the {arch}.block_count KV if present,
// else the highest blk.N index seen in tensor names, plus one.
func (f *File) Layers() int {
	if n := f.Uint(f.Arch() + ".block_count"); n > 0 {
		return int(n)
	}
	max := -1
	for _, ti := range f.Tensors {
		t := ti.Name
		if !strings.HasPrefix(t, "blk.") {
			continue
		}
		rest := t[len("blk."):]
		dot := strings.IndexByte(rest, '.')
		if dot < 0 {
			continue
		}
		n := 0
		for _, c := range rest[:dot] {
			if c < '0' || c > '9' {
				n = -1
				break
			}
			n = n*10 + int(c-'0')
		}
		if n > max {
			max = n
		}
	}
	return max + 1
}

// MTPHead reports whether the file carries a NextN/MTP head, and why.
func (f *File) MTPHead() (bool, string) {
	if n := f.Uint(f.Arch() + ".nextn_predict_layers"); n > 0 {
		return true, fmt.Sprintf("nextn_predict_layers=%d", n)
	}
	markers := []string{"nextn", "eh_proj"}
	for _, t := range f.Tensors {
		for _, m := range markers {
			if strings.Contains(t.Name, m) {
				return true, "tensor " + t.Name
			}
		}
	}
	return false, "no nextn_predict_layers KV and no nextn/eh_proj tensors"
}

// Params returns the total parameter count across all tensors.
func (f *File) Params() uint64 {
	var n uint64
	for _, t := range f.Tensors {
		n += t.Elems()
	}
	return n
}

// TypeStat aggregates tensor count and params for one ggml type.
type TypeStat struct {
	Count  int
	Params uint64
}

// TypeMix groups params by ggml quantization type name.
func (f *File) TypeMix() map[string]TypeStat {
	m := map[string]TypeStat{}
	for _, t := range f.Tensors {
		name := GGMLTypeName(t.Type)
		s := m[name]
		s.Count++
		s.Params += t.Elems()
		m[name] = s
	}
	return m
}

// GGMLTypeName maps a ggml type id to its name.
func GGMLTypeName(id uint32) string {
	names := map[uint32]string{
		0: "F32", 1: "F16", 2: "Q4_0", 3: "Q4_1", 6: "Q5_0", 7: "Q5_1",
		8: "Q8_0", 9: "Q8_1", 10: "Q2_K", 11: "Q3_K", 12: "Q4_K", 13: "Q5_K",
		14: "Q6_K", 15: "Q8_K", 16: "IQ2_XXS", 17: "IQ2_XS", 18: "IQ3_XXS",
		19: "IQ1_S", 20: "IQ4_NL", 21: "IQ3_S", 22: "IQ2_S", 23: "IQ4_XS",
		24: "I8", 25: "I16", 26: "I32", 27: "I64", 28: "F64", 29: "IQ1_M",
		30: "BF16", 39: "MXFP4",
	}
	if n, ok := names[id]; ok {
		return n
	}
	return fmt.Sprintf("type%d", id)
}
