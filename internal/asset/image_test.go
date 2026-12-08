package asset

import (
	"bytes"
	"encoding/base64"
	"encoding/binary"
	"errors"
	"hash/crc32"
	"image"
	"image/color"
	"image/jpeg"
	"image/png"
	"testing"

	"golang.org/x/image/webp"
)

func solid(w, h int) image.Image {
	img := image.NewRGBA(image.Rect(0, 0, w, h))
	for i := range img.Pix {
		img.Pix[i] = 0x80
	}
	img.Set(0, 0, color.RGBA{R: 255, A: 255})
	return img
}

func pngOf(t testing.TB, w, h int) []byte {
	t.Helper()
	var b bytes.Buffer
	if err := png.Encode(&b, solid(w, h)); err != nil {
		t.Fatal(err)
	}
	return b.Bytes()
}

func pngChunk(typ string, data []byte) []byte {
	out := binary.BigEndian.AppendUint32(nil, uint32(len(data)))
	out = append(out, typ...)
	out = append(out, data...)
	return binary.BigEndian.AppendUint32(out, crc32.ChecksumIEEE(append([]byte(typ), data...)))
}

// withPNGChunks inserts chunks after IHDR (8-byte signature + 25-byte IHDR).
func withPNGChunks(p []byte, chunks ...[]byte) []byte {
	out := append([]byte{}, p[:33]...)
	for _, c := range chunks {
		out = append(out, c...)
	}
	return append(out, p[33:]...)
}

func jpegOf(t testing.TB, w, h int) []byte {
	t.Helper()
	var b bytes.Buffer
	if err := jpeg.Encode(&b, solid(w, h), nil); err != nil {
		t.Fatal(err)
	}
	return b.Bytes()
}

func jpegSegment(marker byte, payload []byte) []byte {
	return append([]byte{0xFF, marker, byte((len(payload) + 2) >> 8), byte(len(payload) + 2)}, payload...)
}

// exifWithOrientation is an EXIF payload (little-endian) holding an
// orientation and a GPS-like private string.
func exifWithOrientation(o int) []byte {
	p := []byte("Exif\x00\x00")
	p = append(p, 'I', 'I', 42, 0, 8, 0, 0, 0)
	p = append(p, 2, 0)                                           // two entries
	p = append(p, 0x0F, 0x01, 2, 0, 11, 0, 0, 0, 38, 0, 0, 0)     // Make (ASCII) at offset 38
	p = append(p, 0x12, 0x01, 3, 0, 1, 0, 0, 0, byte(o), 0, 0, 0) // Orientation
	p = append(p, 0, 0, 0, 0)
	return append(p, "GPS-SECRET\x00"...)
}

func withJPEGSegments(j []byte, segs ...[]byte) []byte {
	out := append([]byte{}, j[:2]...)
	for _, s := range segs {
		out = append(out, s...)
	}
	return append(out, j[2:]...)
}

// A 1×1 lossless WebP.
var tinyWebP, _ = base64.StdEncoding.DecodeString("UklGRhoAAABXRUJQVlA4TA0AAAAvAAAAEAcQERGIiP4HAA==")

func riff(chunks ...[]byte) []byte {
	var body []byte
	for _, c := range chunks {
		body = append(body, c...)
	}
	out := append([]byte("RIFF"), binary.LittleEndian.AppendUint32(nil, uint32(4+len(body)))...)
	out = append(out, "WEBP"...)
	return append(out, body...)
}

func webpChunk(fourcc string, data []byte) []byte {
	out := append([]byte(fourcc), binary.LittleEndian.AppendUint32(nil, uint32(len(data)))...)
	out = append(out, data...)
	if len(data)%2 == 1 {
		out = append(out, 0)
	}
	return out
}

func TestProcessPNGKeepsImageDropsText(t *testing.T) {
	in := withPNGChunks(pngOf(t, 30, 20),
		pngChunk("tEXt", []byte("Comment\x00my home address")),
		pngChunk("eXIf", []byte("MM\x00*GPS-SECRET")),
		pngChunk("gAMA", []byte{0, 0, 0xB1, 0x8F}),
	)
	in = append(in, "trailing data after IEND"...)
	img, err := Process(in)
	if err != nil {
		t.Fatal(err)
	}
	if img.MIME != "image/png" || img.Width != 30 || img.Height != 20 {
		t.Fatalf("got %s %dx%d", img.MIME, img.Width, img.Height)
	}
	for _, secret := range []string{"home address", "GPS-SECRET", "tEXt", "eXIf", "trailing"} {
		if bytes.Contains(img.Data, []byte(secret)) {
			t.Errorf("output still contains %q", secret)
		}
	}
	if !bytes.Contains(img.Data, []byte("gAMA")) {
		t.Error("colour chunk dropped")
	}
	if _, err := png.Decode(bytes.NewReader(img.Data)); err != nil {
		t.Fatalf("output does not decode: %v", err)
	}
}

func TestProcessJPEGDropsMetadataKeepsOrientation(t *testing.T) {
	in := withJPEGSegments(jpegOf(t, 40, 20),
		jpegSegment(0xE1, exifWithOrientation(6)),
		jpegSegment(0xE1, []byte("http://ns.adobe.com/xap/1.0/\x00<x:xmpmeta>XMP-SECRET</x:xmpmeta>")),
		jpegSegment(0xED, []byte("Photoshop 3.0\x00IPTC-SECRET")),
		jpegSegment(0xFE, []byte("COMMENT-SECRET")),
	)
	img, err := Process(in)
	if err != nil {
		t.Fatal(err)
	}
	// Rotated 90 degrees: displayed sideways relative to the stored pixels.
	if img.MIME != "image/jpeg" || img.Width != 20 || img.Height != 40 {
		t.Fatalf("got %s %dx%d", img.MIME, img.Width, img.Height)
	}
	for _, secret := range []string{"GPS-SECRET", "XMP-SECRET", "IPTC-SECRET", "COMMENT-SECRET"} {
		if bytes.Contains(img.Data, []byte(secret)) {
			t.Errorf("output still contains %q", secret)
		}
	}
	app1 := bytes.Index(img.Data, []byte("Exif\x00\x00"))
	if app1 < 0 {
		t.Fatal("orientation not kept")
	}
	if o, ok := exifOrientation(img.Data[app1:]); !ok || o != 6 {
		t.Fatalf("orientation = %d, %v", o, ok)
	}
	if _, err := jpeg.Decode(bytes.NewReader(img.Data)); err != nil {
		t.Fatalf("output does not decode: %v", err)
	}
}

func TestProcessJPEGWithoutOrientationAddsNoExif(t *testing.T) {
	img, err := Process(jpegOf(t, 12, 8))
	if err != nil {
		t.Fatal(err)
	}
	if img.Width != 12 || img.Height != 8 || bytes.Contains(img.Data, []byte("Exif")) {
		t.Fatalf("got %dx%d, exif %v", img.Width, img.Height, bytes.Contains(img.Data, []byte("Exif")))
	}
}

func TestProcessWebP(t *testing.T) {
	if cfg, err := webp.DecodeConfig(bytes.NewReader(tinyWebP)); err != nil || cfg.Width != 1 {
		t.Fatalf("test fixture: %v %v", cfg, err)
	}
	img, err := Process(tinyWebP)
	if err != nil || img.MIME != "image/webp" || img.Width != 1 || img.Height != 1 {
		t.Fatalf("simple: %+v %v", img, err)
	}

	// Extended format with EXIF and XMP: both dropped and their flags cleared.
	vp8l := tinyWebP[12:]
	vp8x := webpChunk("VP8X", []byte{0x08 | 0x04, 0, 0, 0, 0, 0, 0, 0, 0, 0})
	in := riff(vp8x, vp8l, webpChunk("EXIF", []byte("GPS-SECRET")), webpChunk("XMP ", []byte("XMP-SECRET")))
	img, err = Process(append(in, "trailing"...))
	if err != nil {
		t.Fatal(err)
	}
	for _, secret := range []string{"GPS-SECRET", "XMP-SECRET", "trailing"} {
		if bytes.Contains(img.Data, []byte(secret)) {
			t.Errorf("output still contains %q", secret)
		}
	}
	if img.Data[20]&(0x08|0x04) != 0 {
		t.Error("metadata flags still set")
	}
	if got := int(binary.LittleEndian.Uint32(img.Data[4:8])); got != len(img.Data)-8 {
		t.Errorf("RIFF size %d for %d bytes", got, len(img.Data))
	}
	if _, err := webp.DecodeConfig(bytes.NewReader(img.Data)); err != nil {
		t.Fatalf("output does not decode: %v", err)
	}
}

func TestProcessRejects(t *testing.T) {
	big := pngOf(t, MaxDimension+1, 1)
	cases := map[string]struct {
		data []byte
		want error
	}{
		"empty":          {nil, ErrUnsupportedFormat},
		"svg":            {[]byte(`<svg xmlns="http://www.w3.org/2000/svg"><script>alert(1)</script></svg>`), ErrUnsupportedFormat},
		"gif":            {[]byte("GIF89a\x01\x00\x01\x00"), ErrUnsupportedFormat},
		"html":           {[]byte("<!doctype html><script>alert(1)</script>"), ErrUnsupportedFormat},
		"truncated png":  {pngOf(t, 10, 10)[:40], ErrInvalidImage},
		"png bad header": {append(append([]byte{}, pngSignature...), pngChunk("tEXt", nil)...), ErrInvalidImage},
		"jpeg garbage":   {[]byte{0xFF, 0xD8, 0xFF, 0xE0, 0x00, 0x01, 0x02}, ErrInvalidImage},
		"webp garbage":   {[]byte("RIFF\x04\x00\x00\x00WEBP"), ErrInvalidImage},
		"webp size lies": {[]byte("RIFF\xff\xff\xff\x7fWEBPVP8L"), ErrInvalidImage},
		"too wide":       {big, ErrDimensions},
	}
	for name, c := range cases {
		if _, err := Process(c.data); !errors.Is(err, c.want) {
			t.Errorf("%s: got %v, want %v", name, err, c.want)
		}
	}
}

func FuzzProcess(f *testing.F) {
	f.Add(pngOf(f, 3, 2))
	f.Add(withJPEGSegments(jpegOf(f, 3, 2), jpegSegment(0xE1, exifWithOrientation(8))))
	f.Add(tinyWebP)
	f.Fuzz(func(t *testing.T, data []byte) {
		img, err := Process(data)
		if err != nil {
			return
		}
		if img.Width < 1 || img.Height < 1 || img.Width > MaxDimension || img.Height > MaxDimension {
			t.Fatalf("accepted %dx%d", img.Width, img.Height)
		}
	})
}
