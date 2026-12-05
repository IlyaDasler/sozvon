package main

import (
	"testing"
	"time"
)

func TestTOTPStepAtEpochSkipsNegativeCounter(t *testing.T) {
	const secret = "JBSWY3DPEHPK3PXP"
	code, err := totpCode(secret, 0)
	if err != nil {
		t.Fatal(err)
	}
	step, ok := totpStep(secret, code, time.Unix(0, 0))
	if !ok || step != 0 {
		t.Fatalf("totpStep at epoch = (%d, %v), want (0, true)", step, ok)
	}
}
