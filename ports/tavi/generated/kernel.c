#include "kernel.h"
#if defined(__AVX512BW__) || defined(__AVX2__)
#include <immintrin.h>
#endif

// Each lane sees at most 255 hits before widening. Only the tail is scalar.
static inline size_t count(const uint8_t *p, size_t n, uint8_t needle) {
    size_t total = 0;
    while (n >= 255*64) {
        uint8_t lane[64] = {0};
        for (size_t k=0; k<255; k++)
            for (size_t j=0; j<64; j++)
                lane[j] += p[64*k+j] == needle;
        for (size_t j=0; j<64; j++) total += lane[j];
        p += 255*64;
        n -= 255*64;
    }
    for (size_t i=0; i<n; i++) total += p[i] == needle;
    return total;
}

static inline int space(uint8_t b) {
    return b == 32 || (b >= 9 && b <= 13);
}
#if defined(__AVX512BW__) && defined(__POPCNT__)
// The six ASCII delimiters have distinct low nibbles. Shuffle a candidate
// per byte, then compare the full byte to reject other codes and UTF-8 bytes.
static inline uint64_t separators(__m512i b) {
    const __m128i table=_mm_setr_epi8(32,-1,-1,-1,-1,-1,-1,-1,-1,9,10,11,12,13,-1,-1);
    return _mm512_cmpeq_epi8_mask(b,_mm512_shuffle_epi8(_mm512_broadcast_i32x4(table),b));
}
#endif
static inline size_t words(const uint8_t *p, size_t n) {
    size_t total = 0;
    int prev = 1;
    // Bit i marks a separator. Shift by one, carrying the preceding block's
    // last bit, then count separator -> nonseparator transitions.
#if defined(__AVX512BW__) && defined(__POPCNT__)
    while (n >= 256) {
        uint64_t a=separators(_mm512_loadu_si512(p));
        uint64_t b=separators(_mm512_loadu_si512(p+64));
        uint64_t c=separators(_mm512_loadu_si512(p+128));
        uint64_t d=separators(_mm512_loadu_si512(p+192));
        total+=__builtin_popcountll(~a & ((a<<1) | (unsigned)prev))
             + __builtin_popcountll(~b & ((b<<1) | (a>>63)))
             + __builtin_popcountll(~c & ((c<<1) | (b>>63)))
             + __builtin_popcountll(~d & ((d<<1) | (c>>63)));
        prev=(int)(d>>63);
        p+=256; n-=256;
    }
    while (n >= 64) {
        uint64_t sep=separators(_mm512_loadu_si512(p));
        total += __builtin_popcountll(~sep & ((sep<<1) | (unsigned)prev));
        prev = (int)(sep >> 63);
        p += 64; n -= 64;
    }
#elif defined(__AVX2__) && defined(__POPCNT__)
    while (n >= 32) {
        __m256i b = _mm256_loadu_si256((const __m256i*)p);
        __m256i offset = _mm256_sub_epi8(b,_mm256_set1_epi8(9));
        __m256i low = _mm256_min_epu8(offset,_mm256_set1_epi8(4));
        uint32_t sep = (uint32_t)_mm256_movemask_epi8(_mm256_or_si256(
          _mm256_cmpeq_epi8(low,offset), _mm256_cmpeq_epi8(b,_mm256_set1_epi8(32))));
        total += __builtin_popcount(~sep & ((sep<<1) | (unsigned)prev));
        prev = (int)(sep >> 31);
        p += 32; n -= 32;
    }
#endif
    for (size_t i=0; i<n; i++) {
        int sep = space(p[i]);
        total += prev & !sep;
        prev = sep;
    }
    return total;
}
static inline size_t chars(const uint8_t *p, size_t n) {
    size_t total = 0;
    for (size_t i=0; i<n; i++) total += (p[i] & 192) != 128;
    return total;
}

#include "machine.h"
const char *tavi_html(void) { return ""; }
int tavi_values(void){return 7;}
int tavi_has_input(void){return 0;}
int tavi_charts(void){return 0;}
int tavi_chart_size(int i){return 0;} int tavi_chart_type(int i){return 0;}
const char *tavi_chart_title(int i){return "";} const char *tavi_chart_label(int i,int j){return "";}
void tavi_chart_layout(int i,const double *values,double *buf){}
int tavi_fields(void) { return 7; }
const char *tavi_prompt(void) { return "\111\156\160\165\164\072\040"; }
const char *tavi_ui_title(void) { return "\124\141\166\151"; }
const char *tavi_ui_subtitle(void) { return ""; }
const char *tavi_ui_input(void) { return "\124\171\160\145\040\157\162\040\160\141\163\164\145\040\164\145\170\164"; }
const char *tavi_ui_sample(void) { return ""; }
const char *tavi_ui_action(void) { return ""; }
const char *tavi_ui_clear(void) { return ""; }
int tavi_is_text(int i) { static const int fields[] = {0,0,0,0,0,0,0,0}; return fields[i]; }
int tavi_widget(int i) { static const int fields[] = {1,2,0,0,0,0,0,0}; return fields[i]; }
const char *tavi_label(int i) {
  static const char names[] = "\103\120\125\000\122\101\115\000\103\157\162\145\163\000\114\157\141\144\040\061\155\000\104\157\167\156\040\113\151\102\057\163\000\125\160\040\113\151\102\057\163\000\125\160\164\151\155\145\040\150";
  static const size_t offsets[] = {0, 4, 8, 14, 22, 33, 42, 0};
  return i>=0 && i<tavi_fields()?names+offsets[i]:"";
}
void tavi_eval(const uint8_t *p, size_t n, double *out) {
  const double v0 = machine.cpuPercent;
  const double v1 = 100;
  const double v2 = v0 / v1;
  const double v3 = 100;
  const double v4 = v2 * v3;
  const double v5 = machine.memoryUsed;
  const double v6 = machine.memoryTotal;
  const double v7 = v5 / v6;
  const double v8 = 100;
  const double v9 = v7 * v8;
  const double v10 = machine.cores;
  const double v11 = machine.loadAverage;
  const double v12 = machine.downloadRate;
  const double v13 = machine.uploadRate;
  const double v14 = machine.uptime;
  const double v15 = 3600;
  const double v16 = v14 / v15;
  out[0] = v4;
  out[1] = v9;
  out[2] = v10;
  out[3] = v11;
  out[4] = v12;
  out[5] = v13;
  out[6] = v16;
}
