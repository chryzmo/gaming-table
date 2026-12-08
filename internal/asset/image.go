package asset

import (
	"bytes"
	"encoding/binary"
	"errors"
	"image"
	"image/jpeg"
	"image/png"

	"golang.org/x/image/webp"
)

// MaxDimension bounds an image's width and height in pixels.
const MaxDimension = 8192

// Errors returned by Process.
var (
	ErrUnsupportedFormat = errors.New("only PNG, JPEG and WebP images are accepted")
	ErrInvalidImage      = errors.New("the file is not a valid image")
	ErrDimensions        = errors.New("image is too large in pixels")
)

// Image is an uploaded image after validation and metadata removal.
type Image struct {
	MIME string
	// Width and Height are as displayed (after any JPEG orientation), which
	// is what browsers report and what map coordinates use.
	Width, Height int
	Data          []byte
}

var (
	pngSignature  = []byte("\x89PNG\r\n\x1a\n")
	jpegSignature = []byte{0xFF, 0xD8, 0xFF}
)

// Process identifies an image by its content (never its name or declared
// type), checks its dimensions and removes metadata that could reveal private
// information, such as location, camera details or comments.
func Process(data []byte) (Image, error) {
	var (
		mime        string
		clean       []byte
		orientation = 1
		decode      func([]byte) (image.Config, error)
		err         error
	)
	switch {
	case bytes.HasPrefix(data, pngSignature):
		mime, decode = "image/png", func(b []byte) (image.Config, error) { return png.DecodeConfig(bytes.NewReader(b)) }
		clean, err = stripPNG(data)
	case bytes.HasPrefix(data, jpegSignature):
		mime, decode = "image/jpeg", func(b []byte) (image.Config, error) { return jpeg.DecodeConfig(bytes.NewReader(b)) }
		clean, orientation, err = stripJPEG(data)
	case len(data) >= 12 && string(data[0:4]) == "RIFF" && string(data[8:12]) == "WEBP":
		mime, decode = "image/webp", func(b []byte) (image.Config, error) { return webp.DecodeConfig(bytes.NewReader(b)) }
		clean, err = stripWebP(data)
	default:
		return Image{}, ErrUnsupportedFormat
	}
	if err != nil {
		return Image{}, ErrInvalidImage
	}
	cfg, err := decode(clean)
	if err != nil {
		return Image{}, ErrInvalidImage
	}
	if cfg.Width < 1 || cfg.Height < 1 || cfg.Width > MaxDimension || cfg.Height > MaxDimension {
		return Image{}, ErrDimensions
	}
	w, h := cfg.Width, cfg.Height
	if orientation >= 5 { // rotated 90 or 270 degrees
		w, h = h, w
	}
	return Image{MIME: mime, Width: w, Height: h, Data: clean}, nil
}

var errMalformed = errors.New("malformed image structure")

// stripPNG keeps only chunks needed to display the image correctly and drops
// text, EXIF, timestamps and anything unknown. Data after IEND is dropped.
func stripPNG(b []byte) ([]byte, error) {
	keep := map[string]bool{
		"IHDR": true, "PLTE": true, "IDAT": true, "IEND": true, "tRNS": true,
		"cHRM": true, "gAMA": true, "iCCP": true, "sBIT": true, "sRGB": true,
		"cICP": true, "pHYs": true, "bKGD": true, "acTL": true, "fcTL": true, "fdAT": true,
	}
	out := append([]byte{}, pngSignature...)
	i := len(pngSignature)
	first := true
	for {
		if i+12 > len(b) {
			return nil, errMalformed
		}
		n := int(binary.BigEndian.Uint32(b[i : i+4]))
		typ := string(b[i+4 : i+8])
		end := i + 12 + n
		if n < 0 || end > len(b) || end < i {
			return nil, errMalformed
		}
		if first && typ != "IHDR" {
			return nil, errMalformed
		}
		first = false
		if keep[typ] {
			out = append(out, b[i:end]...)
		}
		i = end
		if typ == "IEND" {
			return out, nil
		}
	}
}

// stripJPEG removes application and comment segments except JFIF (APP0), the
// colour profile (APP2) and Adobe colour information (APP14). The EXIF
// orientation is kept, re-written as a minimal EXIF segment, so photos are
// not shown sideways.
func stripJPEG(b []byte) ([]byte, int, error) {
	out := []byte{0xFF, 0xD8}
	var body []byte
	orientation := 1
	i := 2
	for {
		if i+2 > len(b) || b[i] != 0xFF {
			return nil, 0, errMalformed
		}
		marker := b[i+1]
		switch {
		case marker == 0xFF: // fill byte
			i++
			continue
		case marker == 0x01 || (marker >= 0xD0 && marker <= 0xD7): // no length
			body = append(body, b[i:i+2]...)
			i += 2
			continue
		case marker == 0xD9: // end of image before any scan
			return nil, 0, errMalformed
		case marker == 0xDA: // start of scan: the rest is image data
			body = append(body, b[i:]...)
			if orientation != 1 {
				out = append(out, exifOrientationSegment(orientation)...)
			}
			return append(out, body...), orientation, nil
		}
		if i+4 > len(b) {
			return nil, 0, errMalformed
		}
		n := int(binary.BigEndian.Uint16(b[i+2 : i+4]))
		end := i + 2 + n
		if n < 2 || end > len(b) {
			return nil, 0, errMalformed
		}
		payload := b[i+4 : end]
		switch {
		case marker == 0xE1:
			if o, ok := exifOrientation(payload); ok {
				orientation = o
			}
		case marker == 0xE0 || marker == 0xE2 || marker == 0xEE:
			body = append(body, b[i:end]...)
		case marker >= 0xE3 && marker <= 0xEF, marker == 0xFE:
			// Other application segments and comments: dropped.
		default:
			body = append(body, b[i:end]...)
		}
		i = end
	}
}

// exifOrientation reads the Orientation tag (0x0112) from IFD0 of an EXIF
// APP1 payload.
func exifOrientation(p []byte) (int, bool) {
	if !bytes.HasPrefix(p, []byte("Exif\x00\x00")) {
		return 0, false
	}
	t := p[6:]
	if len(t) < 8 {
		return 0, false
	}
	var bo binary.ByteOrder
	switch string(t[0:2]) {
	case "II":
		bo = binary.LittleEndian
	case "MM":
		bo = binary.BigEndian
	default:
		return 0, false
	}
	if bo.Uint16(t[2:4]) != 42 {
		return 0, false
	}
	off := int(bo.Uint32(t[4:8]))
	if off < 8 || off+2 > len(t) {
		return 0, false
	}
	count := int(bo.Uint16(t[off : off+2]))
	for k := range count {
		e := off + 2 + 12*k
		if e+12 > len(t) {
			return 0, false
		}
		if bo.Uint16(t[e:e+2]) == 0x0112 && bo.Uint16(t[e+2:e+4]) == 3 {
			v := int(bo.Uint16(t[e+8 : e+10]))
			if v >= 1 && v <= 8 {
				return v, true
			}
			return 0, false
		}
	}
	return 0, false
}

// exifOrientationSegment is an APP1 segment holding only an Orientation tag.
func exifOrientationSegment(o int) []byte {
	seg := []byte{0xFF, 0xE1, 0, 34}
	seg = append(seg, "Exif\x00\x00"...)
	seg = append(seg, 'M', 'M', 0, 42, 0, 0, 0, 8)                    // big-endian TIFF, IFD0 at 8
	seg = append(seg, 0, 1)                                           // one entry
	seg = append(seg, 0x01, 0x12, 0, 3, 0, 0, 0, 1, 0, byte(o), 0, 0) //nolint:gosec // o is 1-8, checked by exifOrientation
	return append(seg, 0, 0, 0, 0)                                    // no next IFD
}

// stripWebP drops EXIF and XMP chunks, clears their flags and drops data
// after the RIFF container.
func stripWebP(b []byte) ([]byte, error) {
	size := int(binary.LittleEndian.Uint32(b[4:8]))
	if size < 4 || 8+size > len(b) {
		return nil, errMalformed
	}
	b = b[:8+size]
	var chunks []byte
	i := 12
	for i < len(b) {
		if i+8 > len(b) {
			return nil, errMalformed
		}
		fourcc := string(b[i : i+4])
		n := int(binary.LittleEndian.Uint32(b[i+4 : i+8]))
		end := i + 8 + n + n%2
		if n < 0 || end > len(b) || end < i {
			return nil, errMalformed
		}
		switch fourcc {
		case "EXIF", "XMP ":
			// Dropped.
		case "VP8X":
			c := append([]byte{}, b[i:end]...)
			if len(c) > 8 {
				c[8] &^= 0x08 | 0x04 // EXIF and XMP present flags
			}
			chunks = append(chunks, c...)
		default:
			chunks = append(chunks, b[i:end]...)
		}
		i = end
	}
	out := make([]byte, 0, 12+len(chunks))
	out = append(out, "RIFF"...)
	out = binary.LittleEndian.AppendUint32(out, uint32(4+len(chunks))) //nolint:gosec // bounded by the upload size limit
	out = append(out, "WEBP"...)
	return append(out, chunks...), nil
}
