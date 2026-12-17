#ifndef TAVI_H
#define TAVI_H
#include <stddef.h>
#include <stdint.h>
const char *tavi_html(void);
int tavi_fields(void);
int tavi_values(void);
int tavi_has_input(void);
int tavi_charts(void);
int tavi_chart_type(int i);
int tavi_chart_size(int i);
const char *tavi_chart_title(int i);
const char *tavi_chart_label(int i,int j);
void tavi_chart_layout(int i,const double *values,double *buf);
const char *tavi_prompt(void);
const char *tavi_ui_title(void);
const char *tavi_ui_subtitle(void);
const char *tavi_ui_input(void);
const char *tavi_ui_sample(void);
const char *tavi_ui_action(void);
const char *tavi_ui_clear(void);
int tavi_is_text(int i);
int tavi_widget(int i);
const char *tavi_label(int i);
void tavi_eval(const uint8_t *data, size_t size, double *out);
#endif
