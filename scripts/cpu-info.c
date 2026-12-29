#include <stdio.h>
#include <cpuid.h>
int main(void) {
  unsigned int eax, ebx, ecx, edx;
  __cpuid_count(1, 0, eax, ebx, ecx, edx);
  int sse42 = (ecx >> 20) & 1, avx = (ecx >> 28) & 1, popcnt = (ecx >> 23) & 1;
  __cpuid_count(7, 0, eax, ebx, ecx, edx);
  int bmi1 = (ebx >> 3) & 1, bmi2 = (ebx >> 8) & 1, adx = (ebx >> 19) & 1, avx2 = (ebx >> 5) & 1, avx512f = (ebx >> 16) & 1;
  unsigned int e0 = 0, e1 = 0, e2 = 0, e3 = 0;
  __cpuid_count(0x80000001u, 0, e0, e1, e2, e3);
  int abm = (e2 >> 5) & 1;
  printf("{\"sse42\":%d,\"avx\":%d,\"avx2\":%d,\"bmi1\":%d,\"bmi2\":%d,\"adx\":%d,\"avx512f\":%d,\"popcnt\":%d,\"lzcntAbm\":%d}\n", sse42, avx, avx2, bmi1, bmi2, adx, avx512f, popcnt, abm);
  return 0;
}