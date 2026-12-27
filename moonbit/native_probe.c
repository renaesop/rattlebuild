// Test host for the native linker's JSON interface. No JS runs in this process.
#include <stdint.h>
#include <stdio.h>
#include <string.h>
#include <unistd.h> // The native export must not conflict with POSIX link().
#include "moonbit.h"

extern moonbit_string_t rattlebuild_link(moonbit_string_t);

int main(void) {
  // Fixed test fixtures in host-endian UTF-16, at most one MiB each.
  static unsigned char bytes[1024 * 1024];
  size_t n = fread(bytes, 1, sizeof bytes, stdin);
  if (ferror(stdin) || !feof(stdin) || n % 2 != 0) return 1;
  moonbit_init();
  moonbit_string_t input = moonbit_make_string_raw((int32_t)(n / 2));
  memcpy(input, bytes, n);
  // The exported function takes ownership of input.
  moonbit_string_t output = rattlebuild_link(input);
  size_t count = Moonbit_array_length(output);
  size_t written = fwrite(output, sizeof *output, count, stdout);
  moonbit_decref(output);
  return written == count && fflush(stdout) == 0 ? 0 : 2;
}
