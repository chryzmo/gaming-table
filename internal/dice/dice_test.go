package dice

import (
	"errors"
	"math"
	"strings"
	"testing"
)

func TestParseValid(t *testing.T) {
	for in, want := range map[string]string{
		"d20":           "1d20",
		"D20":           "1d20",
		"2d20kh1":       "2d20kh1",
		"2d20KL1 + 5":   "2d20kl1 + 5",
		" 4 d 6 k h 3 ": "4d6kh3",
		"4d6kh4":        "4d6",
		"4d6kl4":        "4d6",
		"d%":            "1d100",
		"3d%kl1":        "3d100kl1",
		"1d8+1d6-2":     "1d8 + 1d6 - 2",
		"-1d4+10":       "-1d4 + 10",
		"+2d6":          "2d6",
		"10000+1d2":     "10000 + 1d2",
		"100d1000":      "100d1000",
		"1d2+1d2+1d2+1d2+1d2+1d2+1d2+1d2+1d2+1d2": "1d2 + 1d2 + 1d2 + 1d2 + 1d2 + 1d2 + 1d2 + 1d2 + 1d2 + 1d2",
		"50d6+50d6": "50d6 + 50d6",
		"0+d6":      "0 + 1d6",
		"007d06":    "7d6",
	} {
		e, err := Parse(in)
		if err != nil {
			t.Errorf("Parse(%q): %v", in, err)
			continue
		}
		if got := e.String(); got != want {
			t.Errorf("Parse(%q) = %q, want %q", in, got, want)
		}
		// The canonical form parses to itself.
		if again, err := Parse(e.String()); err != nil || again.String() != want {
			t.Errorf("reparse %q: %v %q", want, err, again.String())
		}
	}
}

func TestParseInvalid(t *testing.T) {
	for in, why := range map[string]string{
		"":            "empty",
		"   ":         "empty",
		"5":           "at least one die",
		"5+3":         "at least one die",
		"0d6":         "at least one die",
		"d":           "number of sides",
		"2d":          "number of sides",
		"d1":          "2 to 1000 sides",
		"d0":          "2 to 1000 sides",
		"d1001":       "2 to 1000 sides",
		"101d6":       "at most 100 dice",
		"51d6+50d6":   "at most 100 dice",
		"1d6+10001":   "at most 10000",
		"1d6+9999999": "number too large",
		"9999999d6":   "number too large",
		"2d20kh0":     "keep between 1 and 2",
		"2d20kh3":     "keep between 1 and 2",
		"2d20kh":      "keep between 1 and 2",
		"2d20k1":      "use kh or kl",
		"2d20kx1":     "use kh or kl",
		"1d6+":        "expected a number or dice",
		"1d6++1":      "expected a number or dice",
		"1d6*2":       "expected + or -",
		"1d6 1":       "expected + or -",
		"(1d6)":       "expected a number or dice",
		"1d6;rm":      "expected + or -",
		"1e5d6":       "expected + or -",
		"1d6+1d6+1d6+1d6+1d6+1d6+1d6+1d6+1d6+1d6+1": "at most 10 terms",
		strings.Repeat("1", MaxLength+1):            "at most 100 characters",
		"1d6\x00":                                   "expected + or -",
		"１d6":                                       "expected a number or dice",
	} {
		_, err := Parse(in)
		if !errors.Is(err, ErrInvalid) || !strings.Contains(err.Error(), why) {
			t.Errorf("Parse(%q) = %v, want %q", in, err, why)
		}
	}
}

// sequence returns a die that yields values in turn.
func sequence(values ...int) func(int) (int, error) {
	return func(int) (int, error) {
		v := values[0]
		values = values[1:]
		return v, nil
	}
}

func TestRollKeepsAndTotals(t *testing.T) {
	for _, c := range []struct {
		expr    string
		rolls   []int
		dropped []bool
		total   int
	}{
		{"2d20kh1+5", []int{7, 15}, []bool{true, false}, 20},
		{"2d20kl1+5", []int{7, 15}, []bool{false, true}, 12},
		{"4d6kh3", []int{3, 1, 6, 1}, []bool{false, false, false, true}, 10},
		{"4d6kl3", []int{3, 1, 6, 1}, []bool{false, false, true, false}, 5},
		// Equal values: the earlier die is kept.
		{"3d6kh1", []int{5, 5, 5}, []bool{false, true, true}, 5},
		{"3d6kl2", []int{2, 2, 2}, []bool{false, false, true}, 4},
		{"-1d4+10", []int{3}, []bool{false}, 7},
		{"1d8-1d6-2", []int{8, 6}, []bool{false, false}, 0},
	} {
		e, err := Parse(c.expr)
		if err != nil {
			t.Fatal(err)
		}
		r, err := e.roll(sequence(c.rolls...))
		if err != nil {
			t.Fatal(err)
		}
		var dropped []bool
		for _, tr := range r.Terms {
			for _, d := range tr.Dice {
				dropped = append(dropped, d.Dropped)
			}
		}
		if r.Total != c.total || r.Expression != e.String() || len(dropped) != len(c.dropped) {
			t.Errorf("%s: %+v", c.expr, r)
			continue
		}
		for i := range dropped {
			if dropped[i] != c.dropped[i] {
				t.Errorf("%s: dropped %v, want %v", c.expr, dropped, c.dropped)
				break
			}
		}
	}
}

// Real rolls stay in range and every face comes up about equally often.
func TestRollIsUniform(t *testing.T) {
	e, _ := Parse("100d6")
	counts := make([]int, 7)
	const rolls = 600
	for range rolls {
		r, err := e.Roll()
		if err != nil {
			t.Fatal(err)
		}
		for _, d := range r.Terms[0].Dice {
			if d.Value < 1 || d.Value > 6 {
				t.Fatalf("die out of range: %d", d.Value)
			}
			counts[d.Value]++
		}
	}
	// 60 000 d6: chi-squared with 5 degrees of freedom; 25.7 is p ≈ 0.0001.
	expected := float64(rolls*100) / 6
	chi := 0.0
	for _, c := range counts[1:] {
		chi += math.Pow(float64(c)-expected, 2) / expected
	}
	if chi > 25.7 {
		t.Fatalf("faces not uniform: %v (chi² %.1f)", counts[1:], chi)
	}
	// Every face of the largest die can come up.
	big, _ := Parse("d1000")
	seen := map[int]bool{}
	for range 20000 {
		r, _ := big.Roll()
		v := r.Terms[0].Dice[0].Value
		if v < 1 || v > 1000 {
			t.Fatalf("d1000 out of range: %d", v)
		}
		seen[v] = true
	}
	if !seen[1] || !seen[1000] || len(seen) < 990 {
		t.Fatalf("d1000 faces seen: %d", len(seen))
	}
}

func FuzzParse(f *testing.F) {
	for _, s := range []string{"2d20kh1+5", "d%", "4d6kl3-1", "1d6+1d6", "100d1000", "-d4", "1d6 + 7"} {
		f.Add(s)
	}
	f.Fuzz(func(t *testing.T, s string) {
		e, err := Parse(s)
		if err != nil {
			if !errors.Is(err, ErrInvalid) {
				t.Fatalf("Parse(%q): unexpected error %v", s, err)
			}
			return
		}
		dice := 0
		for _, tm := range e.Terms {
			dice += tm.Count
			if tm.Sides != 0 && (tm.Sides < MinSides || tm.Sides > MaxSides || tm.Keep >= tm.Count && tm.Keep != 0) {
				t.Fatalf("Parse(%q) accepted %+v", s, tm)
			}
			if tm.Sides == 0 && tm.Value > MaxModifier {
				t.Fatalf("Parse(%q) accepted modifier %d", s, tm.Value)
			}
		}
		if dice < 1 || dice > MaxDice || len(e.Terms) > MaxTerms {
			t.Fatalf("Parse(%q): %d dice in %d terms", s, dice, len(e.Terms))
		}
		again, err := Parse(e.String())
		if err != nil || again.String() != e.String() {
			t.Fatalf("canonical form of %q does not reparse: %q %v", s, e.String(), err)
		}
		r, err := e.Roll()
		if err != nil {
			t.Fatal(err)
		}
		lo, hi := 0, 0
		for _, tm := range e.Terms {
			n := tm.Count
			if tm.Keep > 0 {
				n = tm.Keep
			}
			a, b := n, n*tm.Sides
			if tm.Sides == 0 {
				a, b = tm.Value, tm.Value
			}
			if tm.Sign < 0 {
				a, b = -b, -a
			}
			lo, hi = lo+a, hi+b
		}
		if r.Total < lo || r.Total > hi {
			t.Fatalf("%s rolled %d outside %d..%d", e, r.Total, lo, hi)
		}
	})
}
