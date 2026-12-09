// Package dice parses and rolls generic dice expressions such as "2d20kh1+5".
//
// Grammar (case-insensitive, spaces ignored):
//
//	expression = term { ("+" | "-") term }
//	term       = [ "+" | "-" ] ( dice | integer )
//	dice       = [ count ] "d" ( sides | "%" ) [ ( "kh" | "kl" ) keep ]
//
// "d%" is d100. Keeping the highest or lowest dice is the only rule. The
// parser is bounded and never evaluates anything but this grammar; rolls use
// crypto/rand without modulo bias.
package dice

import (
	"crypto/rand"
	"errors"
	"fmt"
	"math/big"
	"strconv"
	"strings"
)

// Bounds on an expression.
const (
	MaxLength   = 100
	MaxTerms    = 10
	MaxDice     = 100 // in all of an expression's terms
	MinSides    = 2
	MaxSides    = 1000
	MaxModifier = 10000 // the absolute value of one integer term
)

// ErrInvalid wraps every parse error; its message says what is wrong.
var ErrInvalid = errors.New("invalid dice expression")

func invalid(format string, a ...any) error {
	return fmt.Errorf("%w: %s", ErrInvalid, fmt.Sprintf(format, a...))
}

// Term is one part of an expression: dice, or an integer modifier when
// Sides is 0.
type Term struct {
	// Sign is +1 or -1.
	Sign  int `json:"sign"`
	Count int `json:"count,omitempty"`
	Sides int `json:"sides,omitempty"`
	// Keep is how many dice count, 0 for all; KeepLowest keeps the lowest.
	Keep       int  `json:"keep,omitempty"`
	KeepLowest bool `json:"keepLowest,omitempty"`
	// Value is the modifier, when Sides is 0.
	Value int `json:"value,omitempty"`
}

// Expression is a parsed expression.
type Expression struct {
	Terms []Term
}

// Parse validates s against the grammar and the bounds.
func Parse(s string) (Expression, error) {
	if len(s) > MaxLength {
		return Expression{}, invalid("at most %d characters", MaxLength)
	}
	fields := strings.Fields(strings.ToLower(s))
	for i := 1; i < len(fields); i++ {
		// Spaces separate terms; they never join two numbers.
		if isDigit(fields[i-1][len(fields[i-1])-1]) && isDigit(fields[i][0]) {
			return Expression{}, invalid("expected + or - before %q", fields[i])
		}
	}
	src := strings.Join(fields, "")
	if src == "" {
		return Expression{}, invalid("empty")
	}
	p := parser{s: src}
	var e Expression
	dice := 0
	for p.i < len(p.s) {
		if len(e.Terms) == MaxTerms {
			return Expression{}, invalid("at most %d terms", MaxTerms)
		}
		t, err := p.term(len(e.Terms) == 0)
		if err != nil {
			return Expression{}, err
		}
		dice += t.Count
		if dice > MaxDice {
			return Expression{}, invalid("at most %d dice", MaxDice)
		}
		e.Terms = append(e.Terms, t)
	}
	if dice == 0 {
		return Expression{}, invalid("roll at least one die")
	}
	return e, nil
}

func isDigit(c byte) bool { return c >= '0' && c <= '9' }

type parser struct {
	s string
	i int
}

func (p *parser) peek() byte {
	if p.i < len(p.s) {
		return p.s[p.i]
	}
	return 0
}

// number reads up to six digits; ok is false when there are none.
func (p *parser) number() (n int, ok bool, err error) {
	start := p.i
	for p.i < len(p.s) && isDigit(p.s[p.i]) {
		p.i++
	}
	if p.i == start {
		return 0, false, nil
	}
	if p.i-start > 6 {
		return 0, true, invalid("number too large")
	}
	n, _ = strconv.Atoi(p.s[start:p.i])
	return n, true, nil
}

func (p *parser) term(first bool) (Term, error) {
	t := Term{Sign: 1}
	switch p.peek() {
	case '+':
		p.i++
	case '-':
		t.Sign = -1
		p.i++
	default:
		if !first {
			return Term{}, invalid("expected + or - at %q", p.s[p.i:])
		}
	}
	n, hasN, err := p.number()
	if err != nil {
		return Term{}, err
	}
	if p.peek() != 'd' {
		if !hasN {
			return Term{}, invalid("expected a number or dice at %q", p.s[p.i:])
		}
		if n > MaxModifier {
			return Term{}, invalid("modifiers can be at most %d", MaxModifier)
		}
		t.Value = n
		return t, nil
	}
	p.i++ // 'd'
	t.Count = 1
	if hasN {
		t.Count = n
	}
	if t.Count < 1 {
		return Term{}, invalid("roll at least one die")
	}
	if t.Count > MaxDice {
		return Term{}, invalid("at most %d dice", MaxDice)
	}
	if p.peek() == '%' {
		p.i++
		t.Sides = 100
	} else {
		s, ok, err := p.number()
		if err != nil {
			return Term{}, err
		}
		if !ok {
			return Term{}, invalid("dice need a number of sides")
		}
		t.Sides = s
	}
	if t.Sides < MinSides || t.Sides > MaxSides {
		return Term{}, invalid("dice have %d to %d sides", MinSides, MaxSides)
	}
	if p.peek() == 'k' {
		p.i++
		switch p.peek() {
		case 'h':
		case 'l':
			t.KeepLowest = true
		default:
			return Term{}, invalid("use kh or kl to keep dice")
		}
		p.i++
		k, ok, err := p.number()
		if err != nil {
			return Term{}, err
		}
		if !ok || k < 1 || k > t.Count {
			return Term{}, invalid("keep between 1 and %d dice", t.Count)
		}
		// Keeping every die is normalised to no keep.
		if k < t.Count {
			t.Keep = k
		} else {
			t.KeepLowest = false
		}
	}
	return t, nil
}

// String is the expression in canonical form, e.g. "2d20kh1 + 5".
func (e Expression) String() string {
	var b strings.Builder
	for i, t := range e.Terms {
		switch {
		case i > 0 && t.Sign < 0:
			b.WriteString(" - ")
		case i > 0:
			b.WriteString(" + ")
		case t.Sign < 0:
			b.WriteString("-")
		}
		if t.Sides == 0 {
			b.WriteString(strconv.Itoa(t.Value))
			continue
		}
		fmt.Fprintf(&b, "%dd%d", t.Count, t.Sides)
		if t.Keep > 0 {
			k := "kh"
			if t.KeepLowest {
				k = "kl"
			}
			fmt.Fprintf(&b, "%s%d", k, t.Keep)
		}
	}
	return b.String()
}

// Die is one die rolled; Dropped dice do not count.
type Die struct {
	Value   int  `json:"value"`
	Dropped bool `json:"dropped,omitempty"`
}

// TermResult is a term with its dice, when it has any, and what it adds.
type TermResult struct {
	Term
	Dice  []Die `json:"dice,omitempty"`
	Total int   `json:"total"`
}

// Result is a rolled expression.
type Result struct {
	Expression string       `json:"expression"`
	Terms      []TermResult `json:"terms"`
	Total      int          `json:"total"`
}

// Roll rolls e with crypto/rand.
func (e Expression) Roll() (Result, error) {
	return e.roll(func(sides int) (int, error) {
		n, err := rand.Int(rand.Reader, big.NewInt(int64(sides)))
		if err != nil {
			return 0, fmt.Errorf("roll: %w", err)
		}
		return int(n.Int64()) + 1, nil
	})
}

// roll rolls e with die, which returns 1 to sides.
func (e Expression) roll(die func(sides int) (int, error)) (Result, error) {
	r := Result{Expression: e.String(), Terms: make([]TermResult, 0, len(e.Terms))}
	for _, t := range e.Terms {
		tr := TermResult{Term: t}
		if t.Sides == 0 {
			tr.Total = t.Sign * t.Value
		} else {
			tr.Dice = make([]Die, t.Count)
			for i := range tr.Dice {
				v, err := die(t.Sides)
				if err != nil {
					return Result{}, err
				}
				tr.Dice[i].Value = v
			}
			markDropped(tr.Dice, t.Keep, t.KeepLowest)
			sum := 0
			for _, d := range tr.Dice {
				if !d.Dropped {
					sum += d.Value
				}
			}
			tr.Total = t.Sign * sum
		}
		r.Total += tr.Total
		r.Terms = append(r.Terms, tr)
	}
	return r, nil
}

// markDropped drops all but keep dice, the highest unless lowest; among
// equal values the earlier die is kept. keep 0 keeps all.
func markDropped(dice []Die, keep int, lowest bool) {
	if keep == 0 {
		return
	}
	for drop := len(dice) - keep; drop > 0; drop-- {
		worst := -1
		for i, d := range dice {
			if d.Dropped {
				continue
			}
			// The die to drop: the lowest when keeping the highest, and the
			// later of equals.
			if worst < 0 || (!lowest && d.Value <= dice[worst].Value) || (lowest && d.Value >= dice[worst].Value) {
				worst = i
			}
		}
		dice[worst].Dropped = true
	}
}
